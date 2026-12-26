import { AttemptConflictError } from '@tamesystems/durable-effects'
import { isCompleteEnvelope, isJdeError, JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  assertNever,
  createResourceCache,
  executeWidget,
  extractNextPageHref,
  fetchDataServiceNextPage,
  fetchUdcOptions,
  fetchWatchlistCount,
  getMediaObjectText,
  listMediaObjects,
  validateE1AppLaunch,
  validateE1UbeLaunch,
  validateFastPathCommand,
  type E1AppLaunchRequest,
  type EnterpriseOne,
  type MediaObjectDownloadResult,
  type ResourceCache,
  type UbeJobStatusResult,
  type UbePdfDownloadResult,
  type UbeSubmitRequest,
  type UbeSubmitResult,
} from '@tamesystems/rondo-host'

import {
  ATTACHMENT_LOAD_FAILURE_HEADLINE,
  findActiveScanField,
  toRowRecords,
  uiStateKey,
  type ActiveInteractionScope,
} from './block-viewmodels.ts'
import { getBlockChildLists } from './block-descriptors.ts'
import { applyCollectionAction } from './collections.ts'
import {
  clearStackDraftAsync,
  readStackDraftAsync,
  writeStackDraftAsync,
  type StackDraftRecord,
} from './draft-store.ts'
import { evaluateScanMatch } from './scan-match.ts'
import { ORPHANED_TRANSACTION_ID } from './run-plan.ts'
import {
  buildStackScopeKey,
  resolveStackScope,
  sameEffectScope,
  type EffectScope,
} from './scope-key.ts'
import {
  WriterMayBeLiveError,
  bulkLedgerTokenKey,
  formatWriteBlockedMessage,
  inspectMutationCheckpointSync,
  isWriteBlockedEffectMode,
  mutationCheckpointTokenKey,
  readBulkLedgerAsync,
  readMutationCheckpointAsync,
  readWhileBulkIdle,
  requireStackEffectMode,
  resolveBulkLedgerAsync,
  resolveMutationCheckpointAsync,
  type BulkLedgerRecord,
  type BulkRecoveryVerdict,
  type BulkRowOutcome,
  type MutationCheckpoint,
  type MutationCheckpointToken,
  type MutationReconcileVerdict,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import {
  classifyBindingOutcome,
  classifyThrown,
  type JdeOutcome,
  type JdeOutcomeStatus,
} from './classify.ts'
import {
  compareRows,
  evaluateReconcileEvidence,
  extractRowsForCompare,
  isTruncatedJdeReply,
  type CompareRowDiff,
  type ReconcileEvidenceVerdict,
} from './compare.ts'
import { compileTagWriteIntent, executeIntent } from './durable-write-capability.ts'
import { dispatchGuardedJdeWrite } from './guarded-write.ts'
import {
  evaluateExpr,
  evaluatePredicate,
  evaluateText,
  formatDisplayValue,
  readPath,
  type EvalContext,
} from './eval.ts'
import {
  buildSessionExecutionEnvelope,
  sessionEnvelopeIdentityKey,
  verifySessionExecutionEnvelope,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import {
  publishJdeStackSpec,
  rollbackJdeStackVersion,
  type PublishStackOptions,
  type PublishStackResult,
  type RollbackStackOptions,
  type StackCatalogConfig,
} from './jde-catalog.ts'
import {
  isStackEntitled,
  type AuthorizedBranchOption,
  type HostOperatingContext,
} from './host-controller.ts'
import {
  findBadQualityDeclaredTags,
  findBadQualityTagsForCall,
  type StackTagBridge,
  type TagQualityFault,
  type TagSnapshot,
  type TagWriteResult,
} from './ignition-tags.ts'
import {
  compileBindingWriteIntent,
  invokeMutation,
  invokeQuery,
  type InvokeBindingReplied,
} from './invoke-binding.ts'
import { recoverInterruptedRunsAsync, type JournalRunRecord } from './mutation-journal.ts'
import { tagWriteScopeKey } from './mutation-checkpoint-journal.ts'
import {
  readOfflineQueueAsync,
  type OfflineEntryCommandOptions,
  type OfflineQueueEntry,
  type OfflineSyncResult,
} from './offline-queue.ts'
import { buildOrchestrationPayload, validateRepeatingPayloadLimits } from './payload.ts'
import {
  createPreparedDispatchUnit,
  dispatchPreparedMutation,
  type PreparedDispatchUnit,
} from './prepared-dispatch.ts'
import {
  buildReadSnapshotStorageKey,
  formatSnapshotAsOf,
  isReadSnapshotStale,
  readOfflineSnapshotAsync,
  writeOfflineSnapshotAsync,
  type ActiveReadSnapshot,
} from './read-snapshot-store.ts'
import {
  collectAutoLoadAttachments,
  computeCafeOneSignalPatch,
  evaluateReactiveResources,
  type AutoLoadAttachmentPlan,
  type ReactiveResourcePlan,
} from './resources.ts'
import {
  classifyScannedBarcode,
  evaluateScanSubmission,
  parseGs1Barcode,
  type ClassifiedScan,
} from './scan.ts'
import { checkScriptRuntimeSupport } from './script-capabilities.ts'
import {
  addSessionNativeAttachmentNote,
  downloadSessionNativeAttachmentFile,
  loadSessionNativeAttachments,
  sendSessionEmailSummary,
  uploadSessionBinaryAttachment,
  uploadSessionNativeAttachmentFile,
} from './session-attachments.ts'
import { retrySessionFailedBulkRows, runSessionBulkAction } from './session-bulk.ts'
import { runSessionPrintLabel } from './session-print.ts'
import type {
  RunWorkOptions,
  SessionControllerHost,
  SessionWorkKind,
  SessionWorkTicket,
} from './session-controller-host.ts'
import * as gate from './session-dispatch-gate.ts'
import {
  isSessionBusyPhase,
  sessionPhaseOf,
  stackSessionFSM,
  tryTransitionSessionFsm,
  type SessionControlEvent,
  type SessionControlPhase,
  type SessionFsmSnapshot,
} from './session-fsm.ts'
import {
  actionsRequireFormValidation,
  clearStaleSelectionsForStateKey,
  collectCardLiveMetrics,
  collectCardUdcs,
  extractNumericWidgetValue,
  extractResult,
  filterReadOnlyActions,
  findMatchingEditableTable,
  isNotFoundAttachmentError,
  isPlainRecord,
  MAX_ACTIVITY_ENTRIES,
  needsConfirmation,
  outcomeHeadline,
  readCafeOneOverrides,
  resolveInputs,
  resolveRepeatingRows,
  summarizeGridErrors,
  summarizeInputs,
  summarizeReconcilePayload,
  validateCardFormsForGuard,
  validateFormFields,
  validateFormRulesBySeverity,
  withClearedAttachmentPreview,
  type CallAction,
  type OpenAppAction,
} from './session-helpers.ts'
import {
  discardSessionJournalRun,
  discardSessionOfflineEntry,
  enqueueSessionOfflineMutation,
  reconcileSessionJournalStep,
  resolveSessionUnconfirmedJournalStep,
  type JournalStepReconcileResult,
  resumeSessionJournalRun,
  retrySessionOfflineEntry,
  runSessionTransaction,
  runSessionTransactionAction,
  syncSessionOfflineQueue,
  syncSessionQueuedTransactions,
  type JournalCommandOptions,
} from './session-transactions.ts'
import * as ube from './session-ube.ts'
import { hasNonEmptyScopedInputs, hasScopedReadbackMatch } from './spec.ts'
import type {
  BindingExpr,
  BindingTouchesSpec,
  FormFieldSpec,
  FormValidationRule,
  LiteralValue,
  MutationBinding,
  OrchestrationBinding,
  QueryBinding,
  StackAction,
  StackBlock,
  StackScript,
  StackSpec,
  TableBulkActionSpec,
} from './spec.ts'
import { pasteTargetRow } from './table-row-model.ts'
import { collectTableValidationErrors, readAllowedUrlParams } from './table-utils.ts'

// Pure session controller for executing a StackSpec (zero UI runtime dependency).

function matchesReadback(
  unit: PreparedDispatchUnit,
  rec: NonNullable<MutationBinding['reconcileBinding']>,
  query: QueryBinding,
  { reply, extracted }: InvokeBindingReplied,
): boolean {
  if (!isCompleteEnvelope(reply) || isTruncatedJdeReply(reply)) {
    return false
  }
  if (query.resultPath && readPath(reply, query.resultPath) === undefined) {
    return false
  }
  if (!hasScopedReadbackMatch(rec) || !hasNonEmptyScopedInputs(unit.reconcileInputs)) {
    return false
  }
  const checkpoint = {
    ...unit,
    status: 'pending',
    updatedAt: unit.createdAt,
    message: '',
  } as const
  return evaluateReconcileEvidence(checkpoint, reply, extracted, rec.match).verdict === 'confirmed'
}

function countRenderedRows(rows: unknown): number | undefined {
  if (!Array.isArray(rows)) {
    return undefined
  }
  const length = (rows as readonly unknown[]).length
  return length > 0 ? length : undefined
}

class ReactiveQueryFailureError extends Error {
  readonly status: 'failure' | 'unknown'
  readonly technicalDetail?: string | undefined
  readonly actionHint?: 'connect-ais' | undefined

  constructor(
    status: 'failure' | 'unknown',
    message: string,
    meta?: {
      readonly technicalDetail?: string | undefined
      readonly actionHint?: 'connect-ais' | undefined
    },
  ) {
    super(message)
    this.name = 'ReactiveQueryFailureError'
    this.status = status
    this.technicalDetail = meta?.technicalDetail
    this.actionHint = meta?.actionHint
  }
}

function extractThrownNoticeMeta(caught: unknown): {
  readonly technicalDetail?: string | undefined
  readonly actionHint?: 'connect-ais' | undefined
} {
  if (!isJdeError(caught)) {
    return {}
  }
  return {
    ...(typeof caught.cause === 'string' && caught.cause.trim() !== ''
      ? { technicalDetail: caught.cause }
      : {}),
    ...(caught.domainCode === 'ais_data_service_unavailable'
      ? { actionHint: 'connect-ais' as const }
      : {}),
  }
}

export interface PendingConfirmationFact {
  readonly key: string
  readonly value: string
}

export interface PendingConfirmation {
  readonly title: string
  readonly message: string
  readonly actionLabel: string
  readonly bindingKey?: string | undefined
  readonly destination?: string | undefined
  readonly envelope?: SessionExecutionEnvelope | undefined
  readonly touches?: BindingTouchesSpec | undefined
  readonly facts?: readonly PendingConfirmationFact[] | undefined
  readonly onConfirm: () => void
}

export type ActionRunOutcome = 'completed' | 'halted' | 'suspended'

export interface SessionFeedbackEvent {
  readonly id: number
  readonly tone: 'success' | 'error' | 'warning'
  readonly message?: string | undefined
  readonly speak?: string | undefined
}

export interface SessionFocusRequest {
  readonly id: number
  readonly fieldId?: string | undefined
  readonly stateKey?: string | undefined
}

export interface ExecutionNotice {
  readonly status: JdeOutcomeStatus
  readonly headline: string
  readonly guidance: string
  readonly technicalDetail?: string | undefined
  readonly actionHint?: 'connect-ais' | undefined
}

export interface BulkRunProgress {
  readonly label: string
  readonly completed: number
  readonly total: number
  readonly succeeded: number
  readonly failed: number
}

export interface BulkRunSummary {
  readonly bulk: TableBulkActionSpec
  readonly label: string
  readonly total: number
  readonly succeeded: number
  readonly failed: number
  readonly unconfirmed: number
  readonly outcomes: readonly BulkRowOutcome[]
}

export interface ActivityLogEntry {
  readonly id: number
  readonly timestamp: string
  readonly orchestration: string
  readonly label: string
  readonly mode: 'query' | 'mutation' | 'script' | 'app'
  readonly status: JdeOutcomeStatus
  readonly durationMs: number
  readonly message: string
  readonly inputsSummary: string
}

export interface ReconcileCheckState {
  readonly phase: 'unchecked' | 'checking' | 'checked'
  readonly summary?: string | undefined
  readonly verdict?: ReconcileEvidenceVerdict | undefined
  readonly diffs?: readonly CompareRowDiff[] | undefined
  readonly error?: string | undefined
  readonly checkedAt?: number | undefined
}

export interface ActivePdfPreview {
  readonly fileName: string
  readonly dataUri: string
  readonly jobNumber: string
  readonly reportName: string
}

export interface StackSessionSnapshot {
  readonly activeSpecId: string
  readonly currentCardId: string
  readonly drawerCardId: string | undefined
  readonly state: Readonly<Record<string, unknown>>
  readonly fieldErrors: Readonly<Record<string, string>>
  readonly formErrors: readonly string[]
  readonly lastResponse: unknown
  readonly busy: boolean
  readonly dirty: boolean
  readonly activity: readonly ActivityLogEntry[]
  readonly bulkProgress: BulkRunProgress | undefined
  readonly bulkSummary: BulkRunSummary | undefined
  readonly recoveredBulk: BulkLedgerRecord | undefined
  readonly pendingReconcile: MutationCheckpoint | undefined
  readonly reconcileCheck: ReconcileCheckState
  readonly offlineQueue: readonly OfflineQueueEntry[]
  /** Active or queued durable multi-step transactions (Sagas) from `MutationJournal`. */
  readonly journalRuns: readonly JournalRunRecord[]
  /** Scoped offline read snapshots currently active in this session (with stale/as-of status). */
  readonly activeSnapshots: readonly ActiveReadSnapshot[]
  /** True when active data came from an offline snapshot and mutations require a live freshness check. */
  readonly offlineSnapshotNeedsFreshness: boolean
  readonly activePdfPreview: ActivePdfPreview | undefined
  readonly notice: ExecutionNotice | undefined
  readonly pendingConfirm: PendingConfirmation | undefined
  readonly pendingDraft: StackDraftRecord | undefined
  readonly draftRevision: number
  readonly draftError: string | undefined
  readonly lastFeedback: SessionFeedbackEvent | undefined
  readonly lastFocusRequest: SessionFocusRequest | undefined
  readonly lastRefreshedAt: number | undefined
  readonly editedTableRows: Readonly<Record<string, readonly number[]>>
  readonly dirtyTablePaths: readonly string[]
  /** Live OPC-UA / PLC tag values & quality codes (empty when no `tagBridge` is attached). */
  readonly tags: TagSnapshot
  /** Declared `read` tags with `requireGoodQuality !== false` whose live quality is not `good`. */
  readonly badQualityTags: readonly TagQualityFault[]
  /** False when Ignition Gateway connection is lost (mutations disabled). */
  readonly gatewayConnected: boolean
  /** Host-owned operating context (branch/plant, authorized branches, employee entitlements, work center). */
  readonly operatingContext: HostOperatingContext
  /** Non-empty explanation when the operator lacks `meta.requiredEntitlements` (writes blocked fail-closed). */
  readonly entitlementDenied: string | undefined
  /** Explicit XState v6 FSM phase for the session lifecycle. */
  readonly sessionPhase: SessionControlPhase
  /** Active session execution envelope (user, env, branch, targetIdentity, stack, specVersion). */
  readonly executionEnvelope: SessionExecutionEnvelope | undefined
}

export interface CheckPendingReconcileOptions {
  readonly expectedToken?: MutationCheckpointToken | undefined
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
}

export interface AcknowledgeReconcileOptions {
  readonly verdict: MutationReconcileVerdict
  readonly expectedToken: MutationCheckpointToken
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  readonly evidence?: unknown
  readonly message?: string | undefined
}

export interface AcknowledgeRecoveredBulkOptions {
  readonly verdict: BulkRecoveryVerdict
  readonly expectedToken: MutationCheckpointToken
  readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
  readonly message?: string | undefined
}

export type SessionOperatorCommand =
  | {
      readonly kind: 'reconcile-check'
      readonly displayedToken?: MutationCheckpointToken | undefined
      readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
    }
  | {
      readonly kind: 'reconcile-checkpoint'
      readonly displayedToken: MutationCheckpointToken
      readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
      readonly verdict: MutationReconcileVerdict
      readonly evidence?: unknown
      readonly message?: string | undefined
    }
  | {
      readonly kind: 'reconcile-bulk'
      readonly displayedToken: MutationCheckpointToken
      readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
      readonly verdict: BulkRecoveryVerdict
      readonly message?: string | undefined
    }
  | {
      readonly kind: 'reconcile-transaction'
      readonly runId: string
      readonly resolution: 'confirmed-succeeded' | 'explicit-retry'
      readonly displayedToken?: MutationCheckpointToken | undefined
      readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
      readonly confirmedOutput?: unknown
    }
  | {
      readonly kind: 'discard-transaction'
      readonly runId: string
      readonly displayedToken?: MutationCheckpointToken | undefined
      readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
      readonly verdict?: 'confirmed' | 'absent' | 'discard-quarantined' | undefined
    }
  | {
      readonly kind: 'reconcile-offline-retry'
      readonly entryId: string
      readonly displayedToken?: MutationCheckpointToken | undefined
      readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
    }
  | {
      readonly kind: 'discard-offline-entry'
      readonly entryId: string
      readonly displayedToken?: MutationCheckpointToken | undefined
      readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
    }
  | {
      readonly kind: 'enqueue-offline'
      readonly bindingKey: string
      readonly inputs: Readonly<Record<string, BindingExpr>>
      readonly item?: Record<string, unknown> | undefined
      readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
    }
  | {
      readonly kind: 'publish'
      readonly options: PublishStackOptions
      readonly config?: StackCatalogConfig | undefined
      readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
    }
  | {
      readonly kind: 'rollback'
      readonly options: RollbackStackOptions
      readonly config?: StackCatalogConfig | undefined
      readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
    }
  | {
      readonly kind: 'dismiss'
      readonly target: 'notice' | 'bulk-summary'
    }

const VALID_RECONCILE_VERDICTS: ReadonlySet<string> = new Set([
  'confirmed',
  'absent',
  'discard-quarantined',
])

function isValidReconcileVerdict(value: unknown): value is MutationReconcileVerdict {
  return typeof value === 'string' && VALID_RECONCILE_VERDICTS.has(value)
}

interface SessionEpochTicket {
  readonly epoch: number
  readonly scope: EffectScope | undefined
  readonly stateRevision: number
  readonly spec: StackSpec | undefined
  isCurrent(): boolean
  isCurrentScope(): boolean
  commit<T>(fn: () => T): T | undefined
  commitInScope<T>(fn: () => T): T | undefined
}

const INITIAL_RECONCILE_CHECK: ReconcileCheckState = { phase: 'unchecked' }

function sameStringList(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const left = a ?? []
  const right = b ?? []
  return left.length === right.length && left.every((val, idx) => val === right[idx])
}

function sameAuthorizedBranches(
  a: readonly AuthorizedBranchOption[] | undefined,
  b: readonly AuthorizedBranchOption[] | undefined,
): boolean {
  const left = a ?? []
  const right = b ?? []
  return (
    left.length === right.length &&
    left.every((item, idx) => item.code === right[idx]?.code && item.label === right[idx]?.label)
  )
}

function sameOperatingContext(a: HostOperatingContext, b: HostOperatingContext): boolean {
  return (
    (a.branchPlant?.trim() || undefined) === (b.branchPlant?.trim() || undefined) &&
    a.employeeId === b.employeeId &&
    a.workCenter === b.workCenter &&
    sameStringList(a.entitlements, b.entitlements) &&
    sameAuthorizedBranches(a.authorizedBranches, b.authorizedBranches)
  )
}

function classifyTagWriteResult(
  result: TagWriteResult,
  value: unknown,
  tagPath: string,
): { readonly status: JdeOutcomeStatus; readonly message: string } {
  const detail = result.message?.trim()
  if (result.status === 'confirmed') {
    return {
      status: 'success',
      message: `Wrote ${formatDisplayValue(value)} to ${tagPath}.`,
    }
  }
  if (result.status === 'rejected') {
    return {
      status: 'failure',
      message: detail || `Ignition Gateway refused writing ${tagPath}.`,
    }
  }
  return {
    status: 'unknown',
    message:
      detail ||
      `Ignition Gateway did not confirm writing ${formatDisplayValue(value)} to ${tagPath}. Verify the tag value before retrying.`,
  }
}

export class StackSession {
  #spec: StackSpec | undefined
  #e1: EnterpriseOne | undefined
  #onChange: () => void
  #env: StackRuntimeEnv
  #activeSpecId = ''
  #activeUrlSearch: string | undefined
  #activeEnvelopeKey = ''
  #branchPlant: string | undefined
  #operatingContext: HostOperatingContext = {}
  #activeDraftScopeKey = ''
  #draftRevision = 0
  #pendingDraft: StackDraftRecord | undefined
  #draftError: string | undefined
  #draftWriteQueue: Promise<void> = Promise.resolve()
  #lastFeedback: SessionFeedbackEvent | undefined
  #feedbackSeq = 0
  #lastFocusRequest: SessionFocusRequest | undefined
  #focusSeq = 0
  #lastScannedValue: string | undefined
  #activeRoles: readonly string[] | undefined
  #currentCardId = ''
  #drawerCardId: string | undefined
  #activeTabs: Record<string, string> = {}
  #scanScopeVersion = 0
  #scanQueue: {
    readonly barcode: string
    readonly scopeVersion: number
    readonly resolve: (result: ClassifiedScan | undefined) => void
  }[] = []
  #scanDraining = false
  #state: Record<string, unknown> = {}
  #fieldErrors: Record<string, string> = {}
  #formErrors: string[] = []
  #lastResponse: unknown
  #dirty = false
  #activity: ActivityLogEntry[] = []
  #activitySeq = 0
  #bulkProgress: BulkRunProgress | undefined
  #bulkSummary: BulkRunSummary | undefined
  #recoveredBulk: BulkLedgerRecord | undefined
  #bulkRecovery: gate.BulkRecoveryState = { state: 'idle' }
  #pendingReconcile: MutationCheckpoint | undefined
  #reconcileCheck: ReconcileCheckState = INITIAL_RECONCILE_CHECK
  #checkpointHydration: 'idle' | 'hydrating' | 'ready' | 'error' = 'idle'
  #checkpointReadError: string | undefined
  #checkpointHydrationPromise: Promise<void> | undefined
  #offlineQueue: readonly OfflineQueueEntry[] = []
  #offlineHydration: 'idle' | 'hydrating' | 'ready' | 'error' = 'idle'
  #offlineReadError: string | undefined
  #offlineHydrationPromise: Promise<void> | undefined
  #journalRuns: readonly JournalRunRecord[] = []
  #activeSnapshots = new Map<string, ActiveReadSnapshot>()
  #offlineSnapshotNeedsFreshness = false
  #journalHydration: 'idle' | 'hydrating' | 'ready' | 'corrupt' = 'idle'
  #journalCorruptMessage: string | undefined
  #journalHydrationPromise: Promise<void> | undefined
  #txSeq = 0
  #activePdfPreview: ActivePdfPreview | undefined
  #activeUbeRun: ube.ActiveUbeRun | undefined
  /** Confirmed UBE submissions whose job has not been seen to finish, by `ubeJobKey`. */
  #unfinishedUbeJobs = new Map<string, UbeSubmitResult>()
  #notice: ExecutionNotice | undefined
  #pendingConfirm: PendingConfirmation | undefined
  #activeConfirmToken: string | undefined
  #lastRefreshedAt: number | undefined
  #tableBaselines = new Map<string, readonly unknown[]>()
  #editedTableRows = new Map<string, Set<number>>()
  #nextPageLinks = new Map<string, { readonly bindingKey: string; readonly href: string }>()
  #scopedQueryStateKeys = new Set<string>()
  #resourceCache: ResourceCache = createResourceCache({ maxEntries: 120 })
  #tagBridge: StackTagBridge | undefined
  #tagUnsub: (() => void) | undefined
  #signalUnsub: (() => void) | undefined
  #cafeOneUnsub: (() => void) | undefined
  readonly #previewBlobUrls = new Map<string, string>()

  #revokePreviewBlobUrl(stateKey: string): void {
    const prev = this.#previewBlobUrls.get(stateKey)
    if (prev !== undefined) {
      this.#previewBlobUrls.delete(stateKey)
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(prev)
      }
    }
  }
  #resourceSignatures = new Map<string, string>()
  #resourceGen = new Map<string, number>()
  #gatewayConnectedOverride: boolean | undefined
  #fsm: SessionFsmSnapshot = stackSessionFSM.getInitialSnapshot()
  #sessionEpoch = 0
  #stateRevision = 0
  #runSeq = 0
  #workTicketSeq = 0
  #activeWorkTicketId: number | undefined
  #disposed = false
  readonly #host: SessionControllerHost

  constructor(onChange: () => void, runtimeEnv: StackRuntimeEnv) {
    this.#onChange = () => {
      if (!this.#disposed) {
        onChange()
      }
    }
    this.#env = runtimeEnv
    this.#host = this.#createControllerHost()
    this.setTagBridge(this.#env.tagBridge)
    this.#bindSignalBridge()
  }

  #createControllerHost(): SessionControllerHost {
    return {
      env: this.#env,
      resourceCache: this.#resourceCache,
      previewBlobUrls: this.#previewBlobUrls,
      isDisposed: () => this.#disposed,
      getSpec: () => this.#spec,
      getActiveSpecId: () => this.#activeSpecId,
      getActiveBranchPlant: () => this.#branchPlant,
      getActiveEffectScope: () => this.#effectScope(),
      getActiveEnvelope: () => this.#buildActiveEnvelope(),
      getEnterpriseOne: () => this.#e1,
      getState: () => this.#state,
      setStateRecord: (next) => {
        this.#state = next
      },
      nextActivitySeq: () => this.#activitySeq + 1,
      nextTxSeq: () => {
        this.#txSeq += 1
        return this.#txSeq
      },
      runWork: (kind, fn, options) => this.#runWork(kind, fn, options),
      getNotice: () => this.#notice,
      setNotice: (notice) => {
        this.#notice = notice
      },
      setLastResponse: (reply) => {
        this.#lastResponse = reply
      },
      getJournalRuns: () => this.#journalRuns,
      setJournalRuns: (runs) => {
        this.#journalRuns = runs
      },
      getOfflineQueue: () => this.#offlineQueue,
      setOfflineQueue: (entries) => {
        this.#offlineQueue = entries
      },
      getBulkSummary: () => this.#bulkSummary,
      setBulkSummary: (summary) => {
        this.#bulkSummary = summary
      },
      setBulkProgress: (progress) => {
        this.#bulkProgress = progress
      },
      setRecoveredBulk: (ledger) => {
        this.#recoveredBulk = ledger
      },
      setPendingReconcile: (checkpoint) => {
        this.#pendingReconcile = checkpoint
        this.#reconcileCheck = INITIAL_RECONCILE_CHECK
        if (checkpoint !== undefined) {
          this.#transitionPhase({ type: 'REQUIRE_RECONCILE' })
        }
      },
      getTagSnapshot: () => this.#tagSnapshot(),
      context: (item) => this.context(item),
      notify: () => this.#onChange(),
      revokePreviewBlobUrl: (stateKey) => this.#revokePreviewBlobUrl(stateKey),
      recordActivity: (entry) => this.#recordActivity(entry),
      preflightMutationGate: (options) => this.#preflightMutationGate(options),
      awaitHydration: () => this.#awaitRecoveryBarrier(),
      prepareAction: (k, p, t) => this.#capturePreparedEnvelope(k, p, t),
      isPreparedEnvelopeFresh: (p) => this.#isPreparedFresh(p),
      clearOfflineSnapshotGuard: () => {
        this.#clearOfflineSnapshotGuard()
      },
      blockIfBulkGridInvalid: (spec, bulk, rows) => this.#blockIfBulkGridInvalid(spec, bulk, rows),
      withCloseGuard: (active, task) => this.#withCloseGuard(active, task),
      promptConfirm: (request) => this.#promptConfirm(request),
      invalidateResources: (resourceIds) => this.invalidateResources(resourceIds),
      runActions: (actions, item) => this.runActions(actions, item),
      executeCallAction: (action, binding, item) => this.#executeCall(action, binding, item),
    }
  }

  /** Returns the declared `spec.approvals` policies for the active StackSpec. */
  get activeApprovals(): StackSpec['approvals'] {
    return this.#spec?.approvals
  }

  #bindSignalBridge(): void {
    this.#signalUnsub?.()
    this.#signalUnsub = undefined
    const bridge = this.#env.signalBridge
    if (bridge === undefined) {
      return
    }
    this.#signalUnsub = bridge.subscribe((signalKey, sample) => {
      if (this.#disposed || this.#spec === undefined) {
        return
      }
      const sig = this.#spec.signals?.[signalKey]
      if (sig === undefined || sig.source !== 'gatewayStream') {
        return
      }
      if (sig.requireGoodQuality !== false && sample.quality !== 'good') {
        return
      }
      const targetKey = sig.targetStateKey?.trim() || signalKey
      this.#state = { ...this.#state, [targetKey]: sample.value }
      this.#onChange()
      this.#evaluateReactiveResources()
    })
  }

  get #isBusy(): boolean {
    return (
      isSessionBusyPhase(sessionPhaseOf(this.#fsm)) ||
      this.#reconcileCheck.phase === 'checking' ||
      this.#activeUbeRun?.isCurrent() === true
    )
  }

  #transitionPhase(event: SessionControlEvent): boolean {
    const prevPhase = sessionPhaseOf(this.#fsm)
    const result = tryTransitionSessionFsm(this.#fsm, event)
    this.#fsm = result.snapshot
    const nextPhase = sessionPhaseOf(this.#fsm)
    if (prevPhase === 'confirming' && nextPhase !== 'confirming') {
      this.#activeConfirmToken = undefined
      this.#pendingConfirm = undefined
    }
    if (isSessionBusyPhase(prevPhase) && !isSessionBusyPhase(nextPhase)) {
      this.#activeWorkTicketId = undefined
    }
    return result.accepted
  }

  /**
   * Executes foreground (`'work'`) or bulk (`'bulk'`) asynchronous work under strict FSM control.
   *
   * - Refuses to start when `tryTransitionSessionFsm` rejects `START_WORK` / `START_BULK`
   *   (for example while reconciling or while another foreground/bulk task is already running).
   * - Captures active scope, host identity, spec, and EnterpriseOne client synchronously BEFORE
   *   the first `await`.
   * - Binds FSM busy-phase release strictly to the acquiring ticket so `finally` always releases
   *   what it acquired and never leaves `#fsm` wedged in `running` / `bulkRunning`.
   * - Gates all post-await state/notice/activity writes through `ticket.commit(fn)`.
   */
  #advanceEpoch(): void {
    this.#sessionEpoch += 1
  }

  /**
   * Single epoch-liveness ticket authority for background hydrations, reactive resources,
   * draft writes, confirmations, and structured `#runWork` tickets. Retires scattered
   * hand-written `#sessionEpoch` comparisons across `StackSession`.
   */
  #captureEpochTicket(scope: EffectScope | undefined = this.#effectScope()): SessionEpochTicket {
    const epoch = this.#sessionEpoch
    const stateRevision = this.#stateRevision
    const spec = this.#spec
    const isCurrent = (): boolean => !this.#disposed && this.#sessionEpoch === epoch
    const isCurrentScope = (): boolean => isCurrent() && sameEffectScope(this.#effectScope(), scope)
    return {
      epoch,
      scope,
      stateRevision,
      spec,
      isCurrent,
      isCurrentScope,
      commit: <T>(fn: () => T): T | undefined => (isCurrent() ? fn() : undefined),
      commitInScope: <T>(fn: () => T): T | undefined => (isCurrentScope() ? fn() : undefined),
    }
  }

  #buildActiveEnvelope(
    spec: StackSpec | undefined = this.#spec,
    e1: EnterpriseOne | undefined = this.#e1,
    branchPlant: string | undefined = this.#branchPlant,
  ): SessionExecutionEnvelope | undefined {
    if (spec === undefined || e1 === undefined) {
      return undefined
    }
    return buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: e1,
      branchPlant,
      targetIdentity: this.#env.targetIdentity,
    })
  }

  #capturePreparedEnvelope<T>(key: string, payload: T, token?: string) {
    const env = this.#buildActiveEnvelope()
    return env ? gate.capture(this.#captureEpochTicket(), env, key, payload, token) : undefined
  }

  #isPreparedFresh(p: gate.PreparedActionEnvelope<unknown>): boolean {
    return gate.isFresh(p, this.#effectScope(), this.#buildActiveEnvelope())
  }

  #workTransitionEvents(kind: 'work' | 'bulk'): {
    readonly start: SessionControlEvent
    readonly finish: SessionControlEvent
  } {
    if (kind === 'bulk') {
      return { start: { type: 'START_BULK' }, finish: { type: 'FINISH_BULK' } }
    }
    return { start: { type: 'START_WORK' }, finish: { type: 'FINISH_WORK' } }
  }

  #tryAcquireWorkSlot(kind: SessionWorkKind): {
    readonly ok: boolean
    readonly finishEvent?: SessionControlEvent | undefined
  } {
    if (this.#disposed) {
      return { ok: false }
    }
    if (kind === 'reconcile') {
      const phase = sessionPhaseOf(this.#fsm)
      if (this.#activeWorkTicketId !== undefined || (phase !== 'reconciling' && phase !== 'idle')) {
        return { ok: false }
      }
      return { ok: true }
    }
    const events = this.#workTransitionEvents(kind)
    if (!this.#transitionPhase(events.start)) {
      return { ok: false }
    }
    return { ok: true, finishEvent: events.finish }
  }

  #finalizeWorkSlot(
    ticketId: number,
    kind: SessionWorkKind,
    current: boolean,
    needsReconcile: boolean,
    finishEvent: SessionControlEvent | undefined,
  ): void {
    if (this.#activeWorkTicketId !== ticketId) {
      return
    }
    this.#activeWorkTicketId = undefined
    if (kind === 'reconcile') {
      if (current) {
        this.#maybeReleaseReconcilePhase()
        this.#onChange()
      }
      return
    }
    if (finishEvent === undefined) {
      return
    }
    if (current) {
      this.#transitionPhase(needsReconcile ? { type: 'REQUIRE_RECONCILE' } : finishEvent)
      this.#onChange()
    } else if (!this.#disposed && isSessionBusyPhase(sessionPhaseOf(this.#fsm))) {
      this.#transitionPhase(finishEvent)
      this.#onChange()
    }
  }

  #captureWorkContext():
    | {
        readonly spec: StackSpec
        readonly e1: EnterpriseOne
        readonly effectScope: EffectScope | undefined
      }
    | undefined {
    const spec = this.#spec
    const e1 = this.#e1
    if (this.#disposed || spec === undefined || e1 === undefined) {
      return undefined
    }
    return { spec, e1, effectScope: this.#effectScope() }
  }

  async #runWork<T>(
    kind: SessionWorkKind,
    fn: (ticket: SessionWorkTicket) => Promise<T>,
    options?: RunWorkOptions<T>,
  ): Promise<T | undefined> {
    const captured = this.#captureWorkContext()
    if (captured === undefined) {
      return options?.onRejected?.()
    }
    const acquired = this.#tryAcquireWorkSlot(kind)
    if (!acquired.ok) {
      return options?.onRejected?.()
    }

    const epochTicket = this.#captureEpochTicket(captured.effectScope)
    const runSeq = options?.advanceRunSeq === false ? this.#runSeq : ++this.#runSeq
    const ticketId = ++this.#workTicketSeq
    this.#activeWorkTicketId = ticketId
    const capturedScopeId = this.#activeSpecId || captured.spec.meta.id
    const capturedBranchPlant = this.#branchPlant
    const capturedEnvelope = buildSessionExecutionEnvelope({
      spec: captured.spec,
      enterpriseOne: captured.e1,
      branchPlant: capturedBranchPlant,
      targetIdentity: this.#env.targetIdentity,
    })
    let needsReconcile = false

    const isCurrent = (): boolean => epochTicket.isCurrent() && this.#runSeq === runSeq

    const ticket: SessionWorkTicket = {
      kind,
      epoch: epochTicket.epoch,
      runSeq,
      scopeId: capturedScopeId,
      branchPlant: capturedBranchPlant,
      effectScope: captured.effectScope,
      envelope: capturedEnvelope,
      spec: captured.spec,
      e1: captured.e1,
      isCurrent,
      commit: <R>(apply: () => R): R | undefined => (isCurrent() ? apply() : undefined),
      requireReconcile: () => {
        needsReconcile = true
      },
    }

    this.#onChange()
    try {
      return await fn(ticket)
    } finally {
      this.#finalizeWorkSlot(ticketId, kind, isCurrent(), needsReconcile, acquired.finishEvent)
    }
  }

  #promptConfirm(options: {
    readonly title: string
    readonly message: string
    readonly actionLabel: string
    readonly bindingKey?: string | undefined
    readonly destination?: string | undefined
    readonly touches?: BindingTouchesSpec | undefined
    readonly facts?: readonly PendingConfirmationFact[] | undefined
    readonly run: () => Promise<boolean | void>
    readonly remaining?: readonly StackAction[] | undefined
    readonly item?: Record<string, unknown> | undefined
    readonly confirmToken?: string | undefined
  }): void {
    const epochTicket = this.#captureEpochTicket()
    if (!this.#transitionPhase({ type: 'PROMPT_CONFIRM' })) {
      return
    }
    const token = options.confirmToken ?? gate.createConfirmToken()
    const envelope = this.#buildActiveEnvelope()
    this.#activeConfirmToken = token
    this.#pendingConfirm = {
      title: options.title,
      message: options.message,
      actionLabel: options.actionLabel,
      ...(options.bindingKey !== undefined ? { bindingKey: options.bindingKey } : {}),
      ...(options.destination !== undefined ? { destination: options.destination } : {}),
      ...(envelope !== undefined ? { envelope } : {}),
      ...(options.touches !== undefined ? { touches: options.touches } : {}),
      ...(options.facts !== undefined && options.facts.length > 0 ? { facts: options.facts } : {}),
      onConfirm: () => {
        if (!gate.isConfirmTokenActive(this.#activeConfirmToken, token)) {
          return
        }
        this.#activeConfirmToken = undefined
        if (
          !epochTicket.isCurrent() ||
          this.#stateRevision !== epochTicket.stateRevision ||
          this.#spec !== epochTicket.spec
        ) {
          this.#pendingConfirm = undefined
          this.#transitionPhase({ type: 'CANCEL_CONFIRM' })
          this.#notice = {
            status: 'unknown',
            headline: 'Confirmation expired',
            guidance:
              'State or page settings changed before you confirmed — review the inputs and try again.',
          }
          this.#onChange()
          return
        }
        this.#pendingConfirm = undefined
        this.#transitionPhase({ type: 'CANCEL_CONFIRM' })
        this.#onChange()
        void (async () => {
          const ok = await options.run()
          if (ok === true && options.remaining !== undefined && options.remaining.length > 0) {
            await this.runActions(options.remaining, options.item)
          }
        })()
      },
    }
    this.#onChange()
  }

  async #withCloseGuard<T>(mutates: boolean, fn: () => Promise<T>): Promise<T> {
    if (!mutates) {
      return fn()
    }
    this.#e1?.setCloseGuard?.(false)
    try {
      return await fn()
    } finally {
      this.#e1?.setCloseGuard?.(true)
    }
  }

  #effectScope(): EffectScope | undefined {
    const stackId = this.#activeSpecId.trim()
    if (stackId === '') {
      return undefined
    }
    const cleanBranch = this.#branchPlant?.trim() ?? ''
    return cleanBranch !== '' ? { stackId, branchPlant: cleanBranch } : { stackId }
  }

  #entitlementDeniedReason(): string | undefined {
    const required = this.#spec?.meta.requiredEntitlements
    if (required === undefined || required.length === 0) {
      return undefined
    }
    if (isStackEntitled(required, this.#operatingContext)) {
      return undefined
    }
    return `Your operator profile lacks the required workflow entitlement (${required.join(' or ')}) to submit updates in this Stack.`
  }

  #preflightMutationGate(options: {
    readonly label: string
    readonly orchestration: string
    readonly mode: ActivityLogEntry['mode']
    readonly tagFaults?: readonly TagQualityFault[] | undefined
    readonly allowSnapshotFreshnessStep?: boolean | undefined
  }): boolean {
    const effectMode = requireStackEffectMode(this.#env)
    if (this.#blockIfReconcilePending(options.label)) {
      this.#transitionPhase({ type: 'REQUIRE_RECONCILE' })
      return false
    }
    const entitlementDenied = this.#entitlementDeniedReason()
    if (entitlementDenied !== undefined) {
      this.#recordActivity({
        orchestration: options.orchestration,
        label: options.label,
        mode: options.mode,
        status: 'failure',
        durationMs: 0,
        message: entitlementDenied,
        inputsSummary: '(blocked: missing workflow entitlement)',
      })
      this.#notice = {
        status: 'failure',
        headline: `${options.label} blocked — missing workflow entitlement`,
        guidance: entitlementDenied,
      }
      this.#onChange()
      return false
    }
    if (this.#offlineSnapshotNeedsFreshness && options.allowSnapshotFreshnessStep !== true) {
      const guidance =
        'Data in this session was loaded from an offline snapshot. Refresh live JD Edwards data or pass a live freshness check before posting updates.'
      this.#recordActivity({
        orchestration: options.orchestration,
        label: options.label,
        mode: options.mode,
        status: 'failure',
        durationMs: 0,
        message: guidance,
        inputsSummary: '(blocked: offline snapshot requires live freshness check)',
      })
      this.#notice = {
        status: 'failure',
        headline: `${options.label} blocked — offline snapshot requires live freshness check`,
        guidance,
      }
      this.#onChange()
      return false
    }
    if (!this.#isGatewayConnected()) {
      const guidance =
        'Gateway connection lost — mutations are disabled until the Ignition Gateway reconnects.'
      this.#recordActivity({
        orchestration: options.orchestration,
        label: options.label,
        mode: options.mode,
        status: 'failure',
        durationMs: 0,
        message: guidance,
        inputsSummary: '(blocked: gateway disconnected)',
      })
      this.#notice = {
        status: 'failure',
        headline: 'Gateway connection lost — mutations disabled',
        guidance,
      }
      this.#onChange()
      return false
    }
    const faults = options.tagFaults ?? []
    if (faults.length > 0) {
      const summary = faults.map((f) => `${f.label} (${f.quality.toUpperCase()})`).join(', ')
      const guidance = `Blocked "${options.label}" because required PLC tags are not Good quality: ${summary}. Wait for OPC-UA quality to return to Good before retrying.`
      this.#recordActivity({
        orchestration: options.orchestration,
        label: options.label,
        mode: options.mode,
        status: 'failure',
        durationMs: 0,
        message: guidance,
        inputsSummary: `(blocked: bad tag quality — ${summary})`,
      })
      this.#notice = {
        status: 'failure',
        headline: 'PLC tag quality fault — write blocked',
        guidance,
      }
      this.#onChange()
      return false
    }
    if (isWriteBlockedEffectMode(effectMode)) {
      const guidance = formatWriteBlockedMessage(
        effectMode,
        options.label,
        this.#env.durabilityPolicyMessage,
      )
      this.#recordActivity({
        orchestration: options.orchestration,
        label: options.label,
        mode: options.mode,
        status: 'failure',
        durationMs: 0,
        message: guidance,
        inputsSummary: `(blocked: ${effectMode} mode)`,
      })
      this.#notice = {
        status: 'failure',
        headline:
          effectMode === 'preview'
            ? `${options.label} — Blocked (simulated)`
            : `${options.label} blocked`,
        guidance,
      }
      this.#onChange()
      return false
    }
    return true
  }

  /** Attaches or swaps an OPC-UA / PLC tag bridge without losing unsaved session state. */
  setTagBridge(bridge: StackTagBridge | undefined): void {
    if (this.#tagBridge === bridge) {
      return
    }
    this.#tagUnsub?.()
    this.#tagUnsub = undefined
    this.#tagBridge = bridge
    if (bridge !== undefined) {
      this.#tagUnsub = bridge.subscribe(() => {
        this.#onChange()
      })
    }
  }

  /** Synchronizes Gateway connectivity during render without triggering a nested re-render. */
  syncGatewayConnected(connected: boolean | undefined): void {
    this.#gatewayConnectedOverride = connected
  }

  /** Overrides Ignition Gateway connection state (used by Studio HMI simulator & Perspective bridge). */
  setGatewayConnected(connected: boolean | undefined): void {
    if (this.#gatewayConnectedOverride === connected) {
      return
    }
    this.#gatewayConnectedOverride = connected
    this.#onChange()
  }

  #isGatewayConnected(): boolean {
    if (this.#gatewayConnectedOverride !== undefined) {
      return this.#gatewayConnectedOverride
    }
    return this.#env.isGatewayConnected ? this.#env.isGatewayConnected() : true
  }

  #tagSnapshot(): TagSnapshot {
    return this.#tagBridge ? this.#tagBridge.getSnapshot() : {}
  }

  /** Invalidates all in-flight calls and stops further state updates when the frame unmounts. */
  dispose(): void {
    this.#disposed = true
    this.#activeConfirmToken = undefined
    this.#advanceEpoch()
    this.#stateRevision += 1
    this.#runSeq += 1
    this.#cancelPendingScans()
    this.#tagUnsub?.()
    this.#tagUnsub = undefined
    this.#signalUnsub?.()
    this.#signalUnsub = undefined
    this.#cafeOneUnsub?.()
    this.#cafeOneUnsub = undefined
    for (const key of this.#previewBlobUrls.keys()) {
      this.#revokePreviewBlobUrl(key)
    }
  }

  get snapshot(): StackSessionSnapshot {
    const tags = this.#tagSnapshot()
    return {
      activeSpecId: this.#activeSpecId,
      currentCardId: this.#currentCardId,
      drawerCardId: this.#drawerCardId,
      state: this.#state,
      fieldErrors: this.#fieldErrors,
      formErrors: this.#formErrors,
      lastResponse: this.#lastResponse,
      busy: this.#isBusy,
      dirty: this.#dirty,
      activity: this.#activity,
      bulkProgress: this.#bulkProgress,
      bulkSummary: this.#bulkSummary,
      recoveredBulk: this.#recoveredBulk,
      pendingReconcile: this.#pendingReconcile,
      reconcileCheck: this.#reconcileCheck,
      offlineQueue: this.#offlineQueue,
      journalRuns: this.#journalRuns,
      activeSnapshots: [...this.#activeSnapshots.values()],
      offlineSnapshotNeedsFreshness: this.#offlineSnapshotNeedsFreshness,
      activePdfPreview: this.#activePdfPreview,
      notice: this.#notice,
      pendingConfirm: this.#pendingConfirm,
      pendingDraft: this.#pendingDraft,
      draftRevision: this.#draftRevision,
      draftError: this.#draftError,
      lastFeedback: this.#lastFeedback,
      lastFocusRequest: this.#lastFocusRequest,
      lastRefreshedAt: this.#lastRefreshedAt,
      editedTableRows: Object.fromEntries(
        [...this.#editedTableRows.entries()].map(([path, indices]) => [
          path,
          [...indices].sort((a, b) => a - b),
        ]),
      ),
      dirtyTablePaths: [...this.#tableBaselines.keys()],
      tags,
      badQualityTags: this.#spec !== undefined ? findBadQualityDeclaredTags(this.#spec, tags) : [],
      gatewayConnected: this.#isGatewayConnected(),
      operatingContext: this.#operatingContext,
      entitlementDenied: this.#entitlementDeniedReason(),
      sessionPhase: sessionPhaseOf(this.#fsm),
      executionEnvelope: this.#buildActiveEnvelope(),
    }
  }

  /** Synchronizes spec/host without firing side effects during render; returns true when spec reset. */
  sync(
    spec: StackSpec,
    enterpriseOne: EnterpriseOne,
    urlSearch?: string,
    roles?: readonly string[],
  ): boolean {
    this.#e1 = enterpriseOne
    this.#spec = spec
    this.#activeRoles = roles
    const nextEnvelope = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne,
      branchPlant: this.#branchPlant,
      targetIdentity: this.#env.targetIdentity,
    })
    const nextEnvelopeKey = sessionEnvelopeIdentityKey(nextEnvelope)
    if (
      this.#activeSpecId === spec.meta.id &&
      this.#activeUrlSearch === urlSearch &&
      this.#activeEnvelopeKey === nextEnvelopeKey
    ) {
      if (!spec.cards.some((card) => card.id === this.#currentCardId)) {
        this.#currentCardId = spec.initialCard
      }
      if (
        this.#drawerCardId !== undefined &&
        !spec.cards.some((card) => card.id === this.#drawerCardId)
      ) {
        this.#drawerCardId = undefined
      }
      for (const [key, val] of Object.entries(spec.initialState)) {
        if (!(key in this.#state)) {
          this.#state = { ...this.#state, [key]: val }
        }
      }
      return false
    }
    this.#activeSpecId = spec.meta.id
    this.#activeUrlSearch = urlSearch
    this.#activeEnvelopeKey = nextEnvelopeKey
    this.#currentCardId = spec.initialCard
    this.#drawerCardId = undefined
    this.#activeTabs = {}
    this.#cancelPendingScans()
    const cafeOneOverrides = this.#readInitialCafeOneOverrides(enterpriseOne, spec)
    const urlOverrides = readAllowedUrlParams(urlSearch, spec.urlParams)
    this.#state = { ...spec.initialState, ...cafeOneOverrides, ...urlOverrides }
    this.#bindCafeOneSubscription(spec, enterpriseOne)
    this.#resourceSignatures.clear()
    this.#resourceGen.clear()
    this.#resourceCache.clear()
    this.#fieldErrors = {}
    this.#formErrors = []
    this.#lastResponse = undefined
    this.#dirty = false
    this.#activity = []
    this.#bulkProgress = undefined
    this.#bulkSummary = undefined
    this.#recoveredBulk = undefined
    this.#bulkRecovery = { state: 'idle' }
    this.#pendingReconcile = undefined
    this.#reconcileCheck = INITIAL_RECONCILE_CHECK
    this.#checkpointHydration = 'idle'
    this.#checkpointReadError = undefined
    this.#checkpointHydrationPromise = undefined
    this.#offlineQueue = []
    this.#offlineHydration = 'idle'
    this.#offlineReadError = undefined
    this.#offlineHydrationPromise = undefined
    this.#journalRuns = []
    this.#activeSnapshots.clear()
    this.#offlineSnapshotNeedsFreshness = false
    this.#journalHydration = 'idle'
    this.#journalCorruptMessage = undefined
    this.#journalHydrationPromise = undefined
    this.#activePdfPreview = undefined
    this.#notice = undefined
    this.#pendingConfirm = undefined
    this.#activeConfirmToken = undefined
    this.#activeDraftScopeKey = ''
    this.#draftRevision = 0
    this.#pendingDraft = undefined
    this.#draftError = undefined
    this.#lastFeedback = undefined
    this.#lastFocusRequest = undefined
    this.#lastScannedValue = undefined
    this.#lastRefreshedAt = undefined
    this.#tableBaselines.clear()
    this.#editedTableRows.clear()
    this.#nextPageLinks.clear()
    this.#scopedQueryStateKeys.clear()
    this.#fsm = stackSessionFSM.getInitialSnapshot()
    this.#activeWorkTicketId = undefined
    this.#advanceEpoch()
    this.#stateRevision += 1
    this.#runSeq += 1
    return true
  }

  #markCheckpointReadError(message: string): void {
    this.#checkpointHydration = 'error'
    this.#checkpointReadError = message
    this.#notice = {
      status: 'unknown',
      headline: 'Saved update checkpoint could not be read',
      guidance: message,
    }
    this.#onChange()
  }

  #checkpointReadFilter():
    | { readonly environment: string; readonly targetIdentity: string }
    | undefined {
    const envelope = this.#buildActiveEnvelope()
    return envelope !== undefined
      ? { environment: envelope.environment, targetIdentity: envelope.targetIdentity }
      : undefined
  }

  #startCheckpointHydration(scope: EffectScope, epochTicket: SessionEpochTicket): void {
    try {
      const inspected = inspectMutationCheckpointSync(
        scope,
        this.#env,
        this.#checkpointReadFilter(),
      )
      if (inspected.kind === 'ready') {
        this.#checkpointHydration = 'ready'
        this.#checkpointReadError = undefined
        if (inspected.checkpoint !== undefined) {
          this.#pendingReconcile = inspected.checkpoint
          this.#reconcileCheck = INITIAL_RECONCILE_CHECK
          this.#transitionPhase({ type: 'REQUIRE_RECONCILE' })
          this.#onChange()
        }
        return
      }
    } catch (caught: unknown) {
      this.#markCheckpointReadError(
        caught instanceof Error
          ? caught.message
          : 'Durable checkpoint storage could not be read. Writes are blocked until storage recovers.',
      )
      return
    }
    this.#checkpointHydration = 'hydrating'
    this.#checkpointReadError = undefined
    this.#checkpointHydrationPromise = this.#checkAsyncMutationCheckpoint(scope, epochTicket)
  }

  async #awaitCheckpointHydration(): Promise<void> {
    const scope = this.#effectScope()
    if (this.#checkpointHydration === 'idle' && scope !== undefined) {
      this.#startCheckpointHydration(scope, this.#captureEpochTicket(scope))
    }
    if (
      this.#checkpointHydration === 'hydrating' &&
      this.#checkpointHydrationPromise !== undefined
    ) {
      await this.#checkpointHydrationPromise
    }
  }

  async #awaitRecoveryBarrier(): Promise<void> {
    const scope = this.#effectScope()
    if (this.#bulkRecovery.state === 'idle' && scope) {
      const p = this.#checkBulkRecovery(scope, this.#captureEpochTicket(scope))
      this.#bulkRecovery = { state: 'hydrating', promise: p }
    }
    await Promise.all([
      this.#awaitCheckpointHydration(),
      this.#bulkRecovery.promise,
      this.#awaitJournalHydration(),
      this.#awaitOfflineHydration(),
    ])
  }

  #hydrateEffectsForCurrentScope(epochTicket: SessionEpochTicket): void {
    const scope = epochTicket.scope
    if (scope === undefined) {
      return
    }
    this.#startCheckpointHydration(scope, epochTicket)
    const p = this.#checkBulkRecovery(scope, epochTicket)
    this.#bulkRecovery = { state: 'hydrating', promise: p }
    this.#startOfflineHydration(scope, epochTicket)
    this.#startJournalHydration(scope, epochTicket)
  }

  startCurrentCard(): void {
    if (this.#spec !== undefined) {
      const epochTicket = this.#captureEpochTicket()
      this.#hydrateEffectsForCurrentScope(epochTicket)
      void this.#hydrateDraftForCurrentScope(epochTicket)
      this.#triggerOnEnter(this.#spec, this.#currentCardId)
      this.#hydrateCardServices(this.#spec, this.#currentCardId)
      this.#evaluateReactiveResources()
    }
  }

  #readInitialCafeOneOverrides(
    enterpriseOne: EnterpriseOne,
    spec: StackSpec,
  ): Record<string, string> {
    const overrides: Record<string, string> = {
      ...readCafeOneOverrides(enterpriseOne, spec.cafeOneParams),
    }
    const reader = enterpriseOne.readCafeOneInterconnect
    if (reader === undefined) {
      return overrides
    }
    for (const [sigId, sig] of Object.entries(spec.signals ?? {})) {
      if (sig.source !== 'cafeone') {
        continue
      }
      const lookupKey = sig.key?.trim() || sigId
      const targetKey = sig.targetStateKey?.trim() || sigId
      const val = reader(lookupKey)
      if (val !== undefined && val !== '') {
        overrides[targetKey] = val
      }
    }
    return overrides
  }

  #bindCafeOneSubscription(spec: StackSpec, enterpriseOne: EnterpriseOne): void {
    this.#cafeOneUnsub?.()
    this.#cafeOneUnsub = undefined
    const hasCafeOneBindings =
      Object.keys(spec.cafeOneParams ?? {}).length > 0 ||
      Object.values(spec.signals ?? {}).some((sig) => sig.source === 'cafeone')
    if (!hasCafeOneBindings || enterpriseOne.subscribeCafeOneInterconnect === undefined) {
      return
    }
    this.#cafeOneUnsub = enterpriseOne.subscribeCafeOneInterconnect((params) => {
      if (this.#disposed || this.#spec === undefined) {
        return
      }
      const patch = computeCafeOneSignalPatch(this.#spec, params, this.#state)
      if (patch === undefined) {
        return
      }
      this.#state = patch.nextState
      this.#stateRevision += 1
      this.#onChange()
      this.#evaluateReactiveResources()
    })
  }

  #activeCardIds(): Set<string> {
    const ids = new Set<string>()
    if (this.#currentCardId !== '') {
      ids.add(this.#currentCardId)
    }
    if (this.#drawerCardId !== undefined) {
      ids.add(this.#drawerCardId)
    }
    return ids
  }

  /** Forces declared reactive resources to re-fetch immediately. */
  invalidateResources(resourceIds?: readonly string[]): void {
    if (resourceIds === undefined) {
      this.#resourceSignatures.clear()
      this.#resourceCache.invalidate('res:')
      this.#resourceCache.invalidate('mo:')
      this.#resourceCache.invalidate('udc:')
    } else {
      for (const id of resourceIds) {
        this.#resourceSignatures.delete(id)
        this.#resourceCache.invalidate(`res:${id}:`)
      }
    }
    this.#evaluateReactiveResources()
  }

  #evaluateReactiveResources(): void {
    const spec = this.#spec
    const e1 = this.#e1
    if (this.#disposed || spec === undefined || e1 === undefined) {
      return
    }
    const activeCards = this.#activeCardIds()
    const ctx = this.context()
    const epochTicket = this.#captureEpochTicket()
    for (const plan of evaluateReactiveResources(spec, ctx, activeCards)) {
      if (this.#resourceSignatures.get(plan.id) === plan.signature) {
        continue
      }
      this.#resourceSignatures.set(plan.id, plan.signature)
      const gen = (this.#resourceGen.get(plan.id) ?? 0) + 1
      this.#resourceGen.set(plan.id, gen)
      if (plan.enabled) {
        void this.#runReactiveResource(spec, e1, plan, gen, epochTicket)
      }
    }
    for (const plan of collectAutoLoadAttachments(spec, ctx, activeCards)) {
      const sigKey = `auto:${plan.blockId}`
      if (this.#resourceSignatures.get(sigKey) === plan.signature) {
        continue
      }
      this.#resourceSignatures.set(sigKey, plan.signature)
      const gen = (this.#resourceGen.get(sigKey) ?? 0) + 1
      this.#resourceGen.set(sigKey, gen)
      void this.#runAutoLoadAttachment(spec, e1, plan, sigKey, gen, epochTicket)
    }
  }

  async #loadCachedMediaObjectBundle(
    e1: EnterpriseOne,
    structure: string,
    keyValues: readonly string[],
  ): Promise<{
    readonly text: string
    readonly attachments: readonly {
      readonly sequence: number
      readonly name: string
      readonly type: string
      readonly url?: string | undefined
    }[]
  }> {
    const moCacheKey = `mo:${structure}:${keyValues.join('|')}`
    return this.#resourceCache.load(moCacheKey, async () => {
      const [text, items] = await Promise.all([
        getMediaObjectText(e1.client, structure, keyValues).catch((caught: unknown) => {
          if (isNotFoundAttachmentError(caught)) {
            return ''
          }
          throw caught
        }),
        listMediaObjects(e1.client, structure, keyValues).catch((caught: unknown) => {
          if (isNotFoundAttachmentError(caught)) {
            return []
          }
          throw caught
        }),
      ])
      return {
        text,
        attachments: items.map((item) => ({
          sequence: item.sequence,
          name: item.name,
          type: item.type,
          url: item.link,
        })),
      }
    })
  }

  #applyReactiveResourceFailure(
    binding: OrchestrationBinding,
    caught: unknown,
    startedAt: number,
    inputs: Readonly<Record<string, unknown>>,
  ): void {
    const classified =
      caught instanceof ReactiveQueryFailureError
        ? {
            status: caught.status,
            message: caught.message,
            technicalDetail: caught.technicalDetail,
            actionHint: caught.actionHint,
          }
        : { ...classifyThrown(caught), ...extractThrownNoticeMeta(caught) }
    const { status, message, technicalDetail, actionHint } = classified
    this.#notice = {
      status,
      headline: outcomeHeadline(binding, status),
      guidance: message,
      ...(technicalDetail !== undefined ? { technicalDetail } : {}),
      ...(actionHint !== undefined ? { actionHint } : {}),
    }
    this.#recordActivity({
      orchestration: binding.name,
      label: binding.label,
      mode: binding.mode,
      status,
      durationMs: Math.max(0, this.#env.now() - startedAt),
      message,
      inputsSummary: summarizeInputs(inputs),
    })
    this.#onChange()
  }

  async #runReactiveMediaObject(
    e1: EnterpriseOne,
    plan: Extract<ReactiveResourcePlan, { kind: 'mediaObject' }>,
    gen: number,
    epochTicket: SessionEpochTicket,
  ): Promise<void> {
    try {
      const moValue = await this.#loadCachedMediaObjectBundle(e1, plan.structure, plan.keyValues)
      if (!epochTicket.isCurrent() || this.#resourceGen.get(plan.id) !== gen) {
        return
      }
      this.#scopedQueryStateKeys.add(plan.targetStateKey)
      this.#state = withClearedAttachmentPreview(this.#state, plan.targetStateKey, moValue)
      this.#onChange()
    } catch (caught: unknown) {
      if (!epochTicket.isCurrent() || this.#resourceGen.get(plan.id) !== gen) {
        return
      }
      this.#notice = {
        status: 'failure',
        headline: ATTACHMENT_LOAD_FAILURE_HEADLINE,
        guidance: caught instanceof Error ? caught.message : String(caught),
      }
      this.#onChange()
    }
  }

  #clearOfflineSnapshotGuard(): void {
    this.#offlineSnapshotNeedsFreshness = false
    for (const [stateKey, snap] of this.#activeSnapshots.entries()) {
      if (snap.fromOfflineCache) {
        this.#activeSnapshots.set(stateKey, { ...snap, fromOfflineCache: false, stale: false })
      }
    }
  }

  #buildReadSnapshotKey(
    spec: StackSpec,
    e1: EnterpriseOne,
    bindingKey: string,
    resolvedInputs: Readonly<Record<string, unknown>>,
  ): { readonly storageKey: string; readonly scopeKey: string } {
    const draft = spec.meta.draft
    const docScope =
      draft?.scopeKey !== undefined ? evaluateText(draft.scopeKey, this.context()).trim() : ''
    const scope = resolveStackScope({
      environment: e1.user.environment,
      userId: e1.user.userId,
      branchPlant: this.#branchPlant,
      stackId: spec.meta.id,
      docScope: docScope || undefined,
    })
    return {
      storageKey: buildReadSnapshotStorageKey(
        scope,
        bindingKey,
        resolvedInputs,
        String(spec.version),
      ),
      scopeKey: buildStackScopeKey(scope),
    }
  }

  #recordLiveSnapshotRead(options: {
    readonly spec: StackSpec
    readonly e1: EnterpriseOne
    readonly bindingKey: string
    readonly binding: OrchestrationBinding
    readonly targetStateKey: string
    readonly resolvedInputs: Readonly<Record<string, unknown>>
    readonly reply: unknown
    readonly extracted: unknown
    readonly cacheSpec: NonNullable<OrchestrationBinding['cacheOffline']>
  }): void {
    const now = this.#env.now()
    const { storageKey, scopeKey } = this.#buildReadSnapshotKey(
      options.spec,
      options.e1,
      options.bindingKey,
      options.resolvedInputs,
    )
    if (!isTruncatedJdeReply(options.reply)) {
      void writeOfflineSnapshotAsync(
        storageKey,
        {
          schemaVersion: 1,
          scopeKey,
          specVersion: String(options.spec.version),
          binding: options.bindingKey,
          cachedAt: now,
          ttlSeconds: options.cacheSpec.ttlSeconds,
          data: options.extracted,
        },
        this.#env,
        options.cacheSpec.maxBytes,
      )
    }
    this.#activeSnapshots.set(options.targetStateKey, {
      stateKey: options.targetStateKey,
      binding: options.bindingKey,
      label: options.binding.label,
      cachedAt: now,
      ttlSeconds: options.cacheSpec.ttlSeconds,
      stale: false,
      fromOfflineCache: false,
    })
    const anyOffline = [...this.#activeSnapshots.values()].some((entry) => entry.fromOfflineCache)
    if (!anyOffline) {
      this.#offlineSnapshotNeedsFreshness = false
    }
  }

  async #tryFallbackOfflineSnapshot(options: {
    readonly spec: StackSpec
    readonly e1: EnterpriseOne
    readonly bindingKey: string
    readonly binding: OrchestrationBinding
    readonly targetStateKey: string
    readonly resolvedInputs: Readonly<Record<string, unknown>>
    readonly cacheSpec: NonNullable<OrchestrationBinding['cacheOffline']>
  }): Promise<boolean> {
    const { storageKey } = this.#buildReadSnapshotKey(
      options.spec,
      options.e1,
      options.bindingKey,
      options.resolvedInputs,
    )
    const cached = await readOfflineSnapshotAsync(storageKey, this.#env)
    if (
      cached === undefined ||
      (cached.specVersion !== undefined && cached.specVersion !== String(options.spec.version))
    ) {
      return false
    }
    const now = this.#env.now()
    const stale = isReadSnapshotStale(cached, now)
    const baseState = clearStaleSelectionsForStateKey(
      this.#state,
      options.targetStateKey,
      options.spec,
    )
    this.#scopedQueryStateKeys.add(options.targetStateKey)
    this.#state = { ...baseState, [options.targetStateKey]: cached.data }
    this.#activeSnapshots.set(options.targetStateKey, {
      stateKey: options.targetStateKey,
      binding: options.bindingKey,
      label: options.binding.label,
      cachedAt: cached.cachedAt,
      ttlSeconds: cached.ttlSeconds,
      stale,
      fromOfflineCache: true,
    })
    this.#offlineSnapshotNeedsFreshness = true
    const asOf = formatSnapshotAsOf(cached.cachedAt, now, cached.ttlSeconds)
    this.#notice = {
      status: 'unknown',
      headline: `Offline snapshot loaded for ${options.binding.label}`,
      guidance: `Showing cached data ${asOf}. Verify live freshness before posting any updates.`,
    }
    this.#onChange()
    return true
  }

  /** Invalidates and re-fetches reactive resources to refresh any active offline snapshots. */
  refreshOfflineSnapshots(): void {
    this.invalidateResources()
  }

  async #fetchClassifiedReactiveQuery(
    e1: EnterpriseOne,
    binding: QueryBinding,
    inputs: Readonly<Record<string, unknown>>,
    resCacheKey: string,
  ): Promise<{ readonly reply: unknown; readonly extracted: unknown }> {
    const entitlementDenied = this.#entitlementDeniedReason()
    if (entitlementDenied !== undefined) {
      throw new ReactiveQueryFailureError('failure', entitlementDenied)
    }
    return this.#resourceCache.load(resCacheKey, async () => {
      const invoked = await invokeQuery(e1, binding, inputs)
      if (invoked.kind === 'thrown') {
        throw new ReactiveQueryFailureError(
          invoked.thrown.status,
          invoked.thrown.message,
          extractThrownNoticeMeta(invoked.error),
        )
      }
      if (invoked.outcome.status !== 'success') {
        throw new ReactiveQueryFailureError(invoked.outcome.status, invoked.outcome.message)
      }
      return { reply: invoked.reply, extracted: invoked.extracted }
    })
  }

  #isResourceRunCurrent(planId: string, gen: number, epochTicket: SessionEpochTicket): boolean {
    return epochTicket.isCurrent() && this.#resourceGen.get(planId) === gen
  }

  #applyReactiveResourceSuccess(options: {
    readonly spec: StackSpec
    readonly e1: EnterpriseOne
    readonly plan: Extract<ReactiveResourcePlan, { kind: 'orchestration' }>
    readonly binding: OrchestrationBinding
    readonly reply: unknown
    readonly extracted: unknown
    readonly cacheSpec: OrchestrationBinding['cacheOffline']
    readonly startedAt: number
  }): void {
    const { spec, e1, plan, binding, reply, extracted, cacheSpec, startedAt } = options
    const baseState = clearStaleSelectionsForStateKey(this.#state, plan.targetStateKey, spec)
    this.#scopedQueryStateKeys.add(plan.targetStateKey)
    this.#state = { ...baseState, [plan.targetStateKey]: extracted }
    const nextHref = extractNextPageHref(reply)
    if (nextHref !== undefined) {
      this.#nextPageLinks.set(plan.targetStateKey, { bindingKey: plan.binding, href: nextHref })
    } else {
      this.#nextPageLinks.delete(plan.targetStateKey)
      if (isTruncatedJdeReply(reply)) {
        this.#setIncompleteRowsNotice(countRenderedRows(extracted))
      }
    }
    if (cacheSpec !== undefined) {
      this.#recordLiveSnapshotRead({
        spec,
        e1,
        bindingKey: plan.binding,
        binding,
        targetStateKey: plan.targetStateKey,
        resolvedInputs: plan.resolvedInputs,
        reply,
        extracted,
        cacheSpec,
      })
    }
    this.#recordActivity({
      orchestration: binding.name,
      label: binding.label,
      mode: binding.mode,
      status: 'success',
      durationMs: Math.max(0, this.#env.now() - startedAt),
      message: 'Loaded reactive resource.',
      inputsSummary: summarizeInputs(plan.resolvedInputs),
    })
    this.#onChange()
  }

  async #handleReactiveResourceError(options: {
    readonly spec: StackSpec
    readonly e1: EnterpriseOne
    readonly plan: Extract<ReactiveResourcePlan, { kind: 'orchestration' }>
    readonly binding: OrchestrationBinding
    readonly cacheSpec: OrchestrationBinding['cacheOffline']
    readonly caught: unknown
    readonly startedAt: number
  }): Promise<void> {
    const { spec, e1, plan, binding, cacheSpec, caught, startedAt } = options
    if (cacheSpec !== undefined) {
      const restored = await this.#tryFallbackOfflineSnapshot({
        spec,
        e1,
        bindingKey: plan.binding,
        binding,
        targetStateKey: plan.targetStateKey,
        resolvedInputs: plan.resolvedInputs,
        cacheSpec,
      })
      if (restored) {
        return
      }
    }
    this.#applyReactiveResourceFailure(binding, caught, startedAt, plan.resolvedInputs)
  }

  async #runReactiveResource(
    spec: StackSpec,
    e1: EnterpriseOne,
    plan: ReactiveResourcePlan,
    gen: number,
    epochTicket: SessionEpochTicket,
  ): Promise<void> {
    if (plan.kind === 'mediaObject') {
      await this.#runReactiveMediaObject(e1, plan, gen, epochTicket)
      return
    }
    const binding = spec.orchestrations[plan.binding]
    if (binding === undefined || binding.mode !== 'query') {
      return
    }
    const cacheSpec = spec.resources?.[plan.id]?.cacheOffline ?? binding.cacheOffline
    const resCacheKey = `res:${plan.id}:${plan.signature}`
    const cachedEntry = this.#resourceCache.get<{
      readonly reply: unknown
      readonly extracted: unknown
    }>(resCacheKey)
    if (cachedEntry !== undefined) {
      const baseState = clearStaleSelectionsForStateKey(this.#state, plan.targetStateKey, spec)
      this.#scopedQueryStateKeys.add(plan.targetStateKey)
      this.#state = { ...baseState, [plan.targetStateKey]: cachedEntry.extracted }
      this.#onChange()
      return
    }
    const startedAt = this.#env.now()
    try {
      const { reply, extracted } = await this.#fetchClassifiedReactiveQuery(
        e1,
        binding,
        plan.resolvedInputs,
        resCacheKey,
      )
      if (!this.#isResourceRunCurrent(plan.id, gen, epochTicket)) {
        return
      }
      this.#applyReactiveResourceSuccess({
        spec,
        e1,
        plan,
        binding,
        reply,
        extracted,
        cacheSpec,
        startedAt,
      })
    } catch (caught: unknown) {
      if (!this.#isResourceRunCurrent(plan.id, gen, epochTicket)) {
        return
      }
      await this.#handleReactiveResourceError({
        spec,
        e1,
        plan,
        binding,
        cacheSpec,
        caught,
        startedAt,
      })
    }
  }

  #failAutoLoadAttachment(stateKey: string, status: JdeOutcomeStatus, guidance: string): void {
    this.#state = withClearedAttachmentPreview(this.#state, stateKey, undefined)
    this.#notice = {
      status,
      headline: ATTACHMENT_LOAD_FAILURE_HEADLINE,
      guidance,
    }
    this.#onChange()
  }

  async #runAutoLoadNativeAttachment(
    e1: EnterpriseOne,
    plan: Extract<AutoLoadAttachmentPlan, { kind: 'native' }>,
    sigKey: string,
    gen: number,
    epochTicket: SessionEpochTicket,
  ): Promise<void> {
    const moValue = await this.#loadCachedMediaObjectBundle(e1, plan.structure, plan.keyValues)
    if (!epochTicket.isCurrent() || this.#resourceGen.get(sigKey) !== gen) {
      return
    }
    this.#scopedQueryStateKeys.add(plan.stateKey)
    this.#state = withClearedAttachmentPreview(this.#state, plan.stateKey, moValue)
    this.#onChange()
  }

  async #runAutoLoadOrchestrationAttachment(
    spec: StackSpec,
    e1: EnterpriseOne,
    plan: Extract<AutoLoadAttachmentPlan, { kind: 'orchestration' }>,
    sigKey: string,
    gen: number,
    epochTicket: SessionEpochTicket,
  ): Promise<void> {
    const binding = spec.orchestrations[plan.binding]
    if (binding === undefined || binding.mode !== 'query') {
      return
    }
    const invoked = await invokeQuery(e1, binding, plan.resolvedInputs)
    if (!epochTicket.isCurrent() || this.#resourceGen.get(sigKey) !== gen) {
      return
    }
    if (invoked.kind === 'thrown') {
      this.#failAutoLoadAttachment(plan.stateKey, invoked.thrown.status, invoked.thrown.message)
      return
    }
    if (invoked.outcome.status !== 'success') {
      this.#failAutoLoadAttachment(plan.stateKey, invoked.outcome.status, invoked.outcome.message)
      return
    }
    this.#scopedQueryStateKeys.add(plan.stateKey)
    this.#state = withClearedAttachmentPreview(this.#state, plan.stateKey, invoked.extracted)
    this.#onChange()
  }

  async #runAutoLoadAttachment(
    spec: StackSpec,
    e1: EnterpriseOne,
    plan: AutoLoadAttachmentPlan,
    sigKey: string,
    gen: number,
    epochTicket: SessionEpochTicket,
  ): Promise<void> {
    try {
      if (plan.kind === 'native') {
        await this.#runAutoLoadNativeAttachment(e1, plan, sigKey, gen, epochTicket)
      } else {
        await this.#runAutoLoadOrchestrationAttachment(spec, e1, plan, sigKey, gen, epochTicket)
      }
    } catch (caught: unknown) {
      if (!epochTicket.isCurrent() || this.#resourceGen.get(sigKey) !== gen) {
        return
      }
      this.#failAutoLoadAttachment(
        plan.stateKey,
        'failure',
        caught instanceof Error ? caught.message : String(caught),
      )
    }
  }

  #markJournalCorrupt(message: string): void {
    this.#journalHydration = 'corrupt'
    this.#journalCorruptMessage = message
    this.#notice = {
      status: 'unknown',
      headline: 'Corrupt transaction journal — writes blocked',
      guidance: message,
    }
    this.#transitionPhase({ type: 'REQUIRE_RECONCILE' })
    this.#onChange()
  }

  #startJournalHydration(scope: EffectScope, epochTicket: SessionEpochTicket): void {
    this.#journalHydration = 'hydrating'
    this.#journalCorruptMessage = undefined
    this.#journalHydrationPromise = this.#hydrateJournalRuns(scope, epochTicket)
  }

  async #awaitJournalHydration(): Promise<void> {
    const scope = this.#effectScope()
    if (this.#journalHydration === 'idle' && scope !== undefined) {
      this.#startJournalHydration(scope, this.#captureEpochTicket(scope))
    }
    if (this.#journalHydration === 'hydrating' && this.#journalHydrationPromise !== undefined) {
      await this.#journalHydrationPromise
    }
  }

  async #hydrateJournalRuns(scope: EffectScope, epochTicket: SessionEpochTicket): Promise<void> {
    try {
      const recovered = await recoverInterruptedRunsAsync(scope, this.#env)
      epochTicket.commitInScope(() => {
        const visible = recovered
        this.#journalRuns = visible
        this.#journalHydration = 'ready'
        this.#journalCorruptMessage = undefined
        if (visible.some((run) => run.status === 'paused_unconfirmed')) {
          const hasOrphan = visible.some((run) => run.transactionId === ORPHANED_TRANSACTION_ID)
          this.#notice = {
            status: 'unknown',
            headline: 'Unconfirmed transaction step requires review',
            guidance: hasOrphan
              ? 'An orphaned transaction claim has no parent run plan and was quarantined per run. Verify in JD Edwards before discarding or continuing other runs.'
              : 'A multi-step transaction was interrupted while a step was in flight. Verify in JD Edwards before continuing or retrying.',
          }
        }
        this.#onChange()
      })
    } catch (caught: unknown) {
      epochTicket.commitInScope(() => {
        this.#markJournalCorrupt(
          caught instanceof Error
            ? caught.message
            : 'Durable transaction journal is unreadable. Writes are blocked until recovery.',
        )
      })
    }
  }

  /** Runs (or queues offline) a declared durable multi-step `StackSpec.transactions` Saga. */
  async runTransaction(
    transactionId: string,
    options?: { readonly forceOfflineQueue?: boolean | undefined },
  ): Promise<JournalRunRecord | undefined> {
    return runSessionTransaction(this.#host, transactionId, options)
  }

  /** Resumes a paused failed transaction strictly from its failed step without re-running prior steps. */
  async resumeJournalRun(runId: string): Promise<JournalRunRecord | undefined> {
    return resumeSessionJournalRun(this.#host, runId)
  }

  /** Runs the read-only `reconcileBinding` check for a paused unconfirmed transaction step without auto-replaying. */
  async reconcileJournalStep(runId: string): Promise<JournalStepReconcileResult | undefined> {
    return reconcileSessionJournalStep(this.#host, runId)
  }

  /** Resolves an unconfirmed step after the operator checks JD Edwards (`confirmed-succeeded` or `explicit-retry`). */
  async resolveUnconfirmedJournalStep(
    runId: string,
    resolution: 'confirmed-succeeded' | 'explicit-retry',
    confirmedOutput?: unknown,
    options?: JournalCommandOptions,
  ): Promise<JournalRunRecord | undefined> {
    return (await this.executeOperatorCommand({
      kind: 'reconcile-transaction',
      runId,
      resolution,
      displayedToken: options?.expectedToken,
      expectedEnvelope: options?.expectedEnvelope,
      confirmedOutput,
    })) as JournalRunRecord | undefined
  }

  /** Discards a paused or queued transaction and deletes any un-uploaded staged blobs. */
  async discardJournalRun(runId: string, options?: JournalCommandOptions): Promise<boolean> {
    return (
      (await this.executeOperatorCommand({
        kind: 'discard-transaction',
        runId,
        displayedToken: options?.expectedToken,
        expectedEnvelope: options?.expectedEnvelope,
        verdict: options?.verdict,
      })) === true
    )
  }

  /** Synchronizes all offline-queued multi-step transactions in strict FIFO order. */
  async syncQueuedTransactions(): Promise<readonly JournalRunRecord[]> {
    return syncSessionQueuedTransactions(this.#host)
  }

  async #runTransactionAction(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'runTransaction' }>,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    return runSessionTransactionAction(this.#host, spec, action, remaining, item)
  }

  /** Clears any active inline Media Object document preview for `stateKey`. */
  clearAttachmentPreview(stateKey: string): void {
    this.#revokePreviewBlobUrl(stateKey)
    const previewKey = `__mo_preview_${stateKey}`
    if (!(previewKey in this.#state)) {
      return
    }
    const next = { ...this.#state }
    delete next[previewKey]
    this.#state = next
    this.#onChange()
  }

  #applyHydratedCheckpoint(checkpoint: MutationCheckpoint): void {
    const existingKey =
      this.#pendingReconcile !== undefined
        ? mutationCheckpointTokenKey(this.#pendingReconcile)
        : undefined
    if (
      this.#pendingReconcile === undefined ||
      existingKey !== mutationCheckpointTokenKey(checkpoint)
    ) {
      this.#pendingReconcile = checkpoint
      this.#reconcileCheck = INITIAL_RECONCILE_CHECK
      this.#transitionPhase({ type: 'REQUIRE_RECONCILE' })
      this.#onChange()
    }
  }

  async #checkAsyncMutationCheckpoint(
    scope: EffectScope,
    epochTicket: SessionEpochTicket,
  ): Promise<void> {
    try {
      const checkpoint = await readMutationCheckpointAsync(
        scope,
        this.#env,
        this.#checkpointReadFilter(),
      )
      epochTicket.commitInScope(() => {
        this.#checkpointHydration = 'ready'
        this.#checkpointReadError = undefined
        if (checkpoint !== undefined) {
          this.#applyHydratedCheckpoint(checkpoint)
        }
      })
    } catch (caught: unknown) {
      epochTicket.commitInScope(() => {
        this.#markCheckpointReadError(
          caught instanceof Error
            ? caught.message
            : 'Durable checkpoint storage could not be read. Writes are blocked until storage recovers.',
        )
      })
    }
  }

  /** Returns true when a server-side AIS Data Service cursor has more rows for `rowsPath`. */
  hasMoreRows(rowsPath: string): boolean {
    return this.#nextPageLinks.has(rowsPath)
  }

  /** Appends the next AIS Data Service page (`/dataservice/next.ais`) for `rowsPath`. */
  async loadMoreRows(rowsPath: string): Promise<boolean> {
    const e1 = this.#e1
    const spec = this.#spec
    const cursor = this.#nextPageLinks.get(rowsPath)
    if (this.#disposed || e1 === undefined || spec === undefined || cursor === undefined) {
      return false
    }
    const binding = spec.orchestrations[cursor.bindingKey]
    if (binding === undefined) {
      return false
    }
    const loaded = await this.#runWork<boolean>(
      'work',
      async (ticket) => {
        try {
          const reply = await fetchDataServiceNextPage(e1.client, cursor.href)
          const outcome = classifyBindingOutcome('query', reply)
          if (outcome.status !== 'success') {
            ticket.commit(() => {
              this.#notice = {
                status: outcome.status,
                headline: 'Could not load next page',
                guidance: outcome.message,
              }
              this.#onChange()
            })
            return false
          }
          const applied = ticket.commit(() => {
            const nextRows: unknown = extractResult(binding, reply)
            const existing = Array.isArray(this.#state[rowsPath])
              ? (this.#state[rowsPath] as unknown[])
              : []
            const appended = Array.isArray(nextRows)
              ? [...existing, ...(nextRows as unknown[])]
              : existing
            this.#scopedQueryStateKeys.add(rowsPath)
            this.#state = { ...this.#state, [rowsPath]: appended }
            const nextHref = extractNextPageHref(reply)
            if (nextHref !== undefined) {
              this.#nextPageLinks.set(rowsPath, { bindingKey: cursor.bindingKey, href: nextHref })
            } else {
              this.#nextPageLinks.delete(rowsPath)
              if (isTruncatedJdeReply(reply)) {
                this.#setIncompleteRowsNotice(countRenderedRows(this.#state[rowsPath]))
              }
            }
            this.#onChange()
            return true
          })
          return applied === true
        } catch (caught: unknown) {
          ticket.commit(() => {
            this.#notice = {
              status: 'failure',
              headline: 'Could not load next page',
              guidance: caught instanceof Error ? caught.message : String(caught),
            }
            this.#onChange()
          })
          return false
        }
      },
      { advanceRunSeq: false, onRejected: () => false },
    )
    return loaded === true
  }

  /** Reads native JD Edwards Media Object (`F00165`) notes and attachments directly via AIS. */
  async loadNativeAttachments(
    stateKey: string,
    structure: string,
    keyValues: readonly string[],
    preservePreview = false,
  ): Promise<boolean> {
    return loadSessionNativeAttachments(this.#host, stateKey, structure, keyValues, preservePreview)
  }

  /** Appends a plain-text Media Object note (`F00165`) directly via AIS and refreshes the list. */
  async addNativeAttachmentNote(
    stateKey: string,
    structure: string,
    keyValues: readonly string[],
    text: string,
    draftKey?: string,
  ): Promise<boolean> {
    return addSessionNativeAttachmentNote(
      this.#host,
      stateKey,
      structure,
      keyValues,
      text,
      draftKey,
    )
  }

  /** Uploads a binary photo/file directly to JD Edwards Media Objects (`F00165`) and refreshes the list. */
  async uploadNativeAttachmentFile(
    stateKey: string,
    structure: string,
    keyValues: readonly string[],
    file: { readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array },
  ): Promise<boolean> {
    return uploadSessionNativeAttachmentFile(this.#host, stateKey, structure, keyValues, file)
  }

  /** Downloads a binary Media Object (`F00165`) file and caches its preview data URI in session state. */
  async downloadNativeAttachmentFile(
    stateKey: string,
    structure: string,
    keyValues: readonly string[],
    sequence: number,
    fileName?: string,
  ): Promise<MediaObjectDownloadResult | undefined> {
    return downloadSessionNativeAttachmentFile(
      this.#host,
      stateKey,
      structure,
      keyValues,
      sequence,
      fileName,
    )
  }

  /** Submits a JD Edwards Batch Application (UBE) via AIS `/report/execute.ais`. */
  async runUbeReport(request: UbeSubmitRequest): Promise<UbeSubmitResult | undefined> {
    return ube.runSessionUbeReport(this.#host, request)
  }

  /** Polls `F986110` for the latest status of a submitted UBE job. */
  async checkUbeJobStatus(jobNumber: string): Promise<UbeJobStatusResult | undefined> {
    return ube.checkSessionUbeJobStatus(this.#host, jobNumber)
  }

  /** Downloads a completed UBE PDF output with a previewable data URI. */
  async fetchUbePdf(request: {
    readonly jobNumber: string
    readonly executionServer: string
    readonly reportName?: string | undefined
    readonly reportVersion?: string | undefined
  }): Promise<UbePdfDownloadResult | undefined> {
    return ube.fetchSessionUbePdf(this.#host, request)
  }

  #trackMetadataHydration(
    myRun: number,
    epochTicket: SessionEpochTicket,
    cardId: string,
    promise: Promise<unknown>,
    target: {
      readonly valueKey: string
      readonly errorKey: string
      readonly errorPrefix: string
      readonly headline: string
    },
  ): void {
    const isActiveForCard = (): boolean =>
      !this.#disposed &&
      epochTicket.isCurrent() &&
      myRun === this.#runSeq &&
      (this.#currentCardId === cardId || this.#drawerCardId === cardId)
    void promise.then(
      (value) => {
        if (!isActiveForCard()) {
          return
        }
        const next: Record<string, unknown> = {
          ...this.#state,
          [target.valueKey]: value,
        }
        delete next[target.errorKey]
        this.#state = next
        this.#onChange()
      },
      (caught: unknown) => {
        if (!isActiveForCard()) {
          return
        }
        const raw = caught instanceof Error ? caught.message.trim() : String(caught).trim()
        const detail = raw !== '' ? raw : 'Check JD Edwards access or refresh to try again.'
        const next: Record<string, unknown> = {
          ...this.#state,
          [target.errorKey]: `${target.errorPrefix}: ${detail}`,
        }
        delete next[target.valueKey]
        this.#state = next
        if (this.#notice === undefined || this.#notice.status === 'success') {
          this.#notice = { status: 'failure', headline: target.headline, guidance: detail }
        }
        this.#onChange()
      },
    )
  }

  #hydrateCardServices(spec: StackSpec, cardId: string): void {
    const e1 = this.#e1
    if (e1 === undefined || e1.client.callAISService === undefined) {
      return
    }
    const card = spec.cards.find((candidate) => candidate.id === cardId)
    if (card === undefined) {
      return
    }
    const myRun = this.#runSeq
    const epochTicket = this.#captureEpochTicket()
    for (const udc of collectCardUdcs(card.blocks)) {
      const valueKey = uiStateKey.udc(udc.sy, udc.rt)
      const errorKey = uiStateKey.udcError(udc.sy, udc.rt)
      const udcCacheKey = `udc:${udc.sy}:${udc.rt}`
      const cached =
        this.#resourceCache.get<readonly { readonly value: string; readonly label: string }[]>(
          udcCacheKey,
        )
      if (cached !== undefined) {
        const next: Record<string, unknown> = { ...this.#state, [valueKey]: cached }
        delete next[errorKey]
        this.#state = next
        continue
      }
      const udcLabel = `Could not load dropdown options (${udc.sy}/${udc.rt})`
      this.#trackMetadataHydration(
        myRun,
        epochTicket,
        cardId,
        this.#resourceCache.load(udcCacheKey, async () => {
          const opts = await fetchUdcOptions(e1.client, udc.sy, udc.rt)
          return opts.map((opt) => ({
            value: opt.code,
            label: opt.description === opt.code ? opt.code : `${opt.code} — ${opt.description}`,
          }))
        }),
        { valueKey, errorKey, errorPrefix: udcLabel, headline: udcLabel },
      )
    }
    for (const metric of collectCardLiveMetrics(card.blocks)) {
      if (metric.watchlistId) {
        this.#trackMetadataHydration(
          myRun,
          epochTicket,
          cardId,
          fetchWatchlistCount(e1.client, metric.watchlistId),
          {
            valueKey: uiStateKey.watchlist(metric.id),
            errorKey: uiStateKey.watchlistError(metric.id),
            errorPrefix: 'Watchlist unavailable',
            headline: `Could not load watchlist (${metric.watchlistId})`,
          },
        )
      } else if (metric.widgetId) {
        const effectMode = requireStackEffectMode(this.#env)
        if (isWriteBlockedEffectMode(effectMode)) {
          const next = { ...this.#state }
          delete next[uiStateKey.widget(metric.id)]
          next[uiStateKey.widgetError(metric.id)] =
            'Widget execution is disabled in preview and read-only modes.'
          this.#state = next
          this.#onChange()
        } else {
          const value = executeWidget(e1.client, metric.widgetId).then(extractNumericWidgetValue)
          this.#trackMetadataHydration(myRun, epochTicket, cardId, value, {
            valueKey: uiStateKey.widget(metric.id),
            errorKey: uiStateKey.widgetError(metric.id),
            errorPrefix: 'Widget unavailable',
            headline: `Could not load widget (${metric.widgetId})`,
          })
        }
      }
    }
  }

  /**
   * Dismisses the active ephemeral runtime notice banner strictly in view state.
   * Never disposes or alters durable journals, reconciliation locks, or outbox entries.
   */
  dismissNotice(): void {
    void this.executeOperatorCommand({ kind: 'dismiss', target: 'notice' })
  }

  /** Re-runs strictly read-only `onEnter` lookups and reactive resources for the active card. */
  refreshCurrentCard(): void {
    const spec = this.#spec
    if (
      this.#disposed ||
      spec === undefined ||
      this.#isBusy ||
      this.#pendingConfirm !== undefined
    ) {
      return
    }
    this.invalidateResources()
    const card = spec.cards.find((candidate) => candidate.id === this.#currentCardId)
    const safeActions = card?.onEnter ? filterReadOnlyActions(spec, card.onEnter) : []
    this.#lastRefreshedAt = this.#env.now()
    if (safeActions.length > 0) {
      void this.runActions(safeActions)
    } else {
      this.#onChange()
    }
    this.#hydrateCardServices(spec, this.#currentCardId)
  }

  #buildReconcileCheckOutcome(
    checkpoint: MutationCheckpoint,
    recSpec: NonNullable<OrchestrationBinding['reconcileBinding']>,
    reply: unknown,
    extracted: unknown,
  ): ReconcileCheckState {
    if (recSpec.match !== undefined) {
      const evidence = evaluateReconcileEvidence(checkpoint, reply, extracted, recSpec.match)
      return {
        phase: 'checked',
        verdict: evidence.verdict,
        diffs: evidence.diffs,
        summary: evidence.summary,
        checkedAt: this.#env.now(),
      }
    }
    const summary = summarizeReconcilePayload(extracted, recSpec.summaryTemplate, (item) =>
      this.context(item),
    )
    return { phase: 'checked', summary, checkedAt: this.#env.now() }
  }

  #matchesActiveReconcileToken(expectedTokenKey: string | undefined): boolean {
    if (expectedTokenKey === undefined) {
      return true
    }
    return (
      this.#pendingReconcile !== undefined &&
      mutationCheckpointTokenKey(this.#pendingReconcile) === expectedTokenKey
    )
  }

  #applyReconcileQueryReply(
    checkpoint: MutationCheckpoint,
    recSpec: NonNullable<OrchestrationBinding['reconcileBinding']>,
    queryBinding: OrchestrationBinding,
    resolvedInputs: Readonly<Record<string, unknown>>,
    invoked: InvokeBindingReplied,
    startedAt: number,
  ): boolean {
    const { outcome, reply, extracted } = invoked
    this.#recordActivity({
      orchestration: queryBinding.name,
      label: `Check JDE (${queryBinding.label})`,
      mode: 'query',
      status: outcome.status,
      durationMs: Math.max(0, this.#env.now() - startedAt),
      message: outcome.message,
      inputsSummary: summarizeInputs(resolvedInputs),
    })
    if (outcome.status !== 'success') {
      this.#reconcileCheck = { phase: 'unchecked', error: outcome.message }
      this.#onChange()
      return false
    }
    if (recSpec.targetStateKey) {
      this.#scopedQueryStateKeys.add(recSpec.targetStateKey)
      this.#state = { ...this.#state, [recSpec.targetStateKey]: extracted }
    }
    this.#reconcileCheck = this.#buildReconcileCheckOutcome(checkpoint, recSpec, reply, extracted)
    this.#onChange()
    return true
  }

  async #executeReconcileQuery(
    ticket: SessionWorkTicket,
    checkpoint: MutationCheckpoint,
    recSpec: NonNullable<OrchestrationBinding['reconcileBinding']>,
    queryBinding: QueryBinding,
  ): Promise<boolean> {
    const expectedTokenKey = mutationCheckpointTokenKey(checkpoint)
    const startedAt = this.#env.now()
    ticket.commit(() => {
      this.#reconcileCheck = { phase: 'checking' }
      this.#onChange()
    })
    const resolvedInputs =
      checkpoint.reconcileInputs ?? resolveInputs(recSpec.inputs ?? {}, this.context())
    const invoked = await invokeQuery(ticket.e1, queryBinding, resolvedInputs)
    return (
      ticket.commit(() => {
        if (!this.#matchesActiveReconcileToken(expectedTokenKey)) {
          return false
        }
        if (invoked.kind === 'thrown') {
          this.#reconcileCheck = { phase: 'unchecked', error: invoked.thrown.message }
          this.#onChange()
          return false
        }
        return this.#applyReconcileQueryReply(
          checkpoint,
          recSpec,
          queryBinding,
          resolvedInputs,
          invoked,
          startedAt,
        )
      }) === true
    )
  }

  #validateReconcileCheckPreconditions(
    ticket: SessionWorkTicket,
    options: CheckPendingReconcileOptions | undefined,
  ):
    | { readonly ok: true; readonly checkpoint: MutationCheckpoint }
    | {
        readonly ok: false
        readonly error?: string | undefined
        readonly contextMismatch?: boolean
      } {
    const checkpoint = this.#pendingReconcile
    if (checkpoint === undefined) {
      return { ok: false }
    }
    if (options?.expectedToken !== undefined) {
      const expectedKey = `${options.expectedToken.scopeKey}\0${options.expectedToken.attemptId}\0${options.expectedToken.revision}`
      if (expectedKey !== mutationCheckpointTokenKey(checkpoint)) {
        return { ok: false }
      }
    }
    if (options?.expectedEnvelope !== undefined) {
      const expectedCheck = verifySessionExecutionEnvelope({
        persisted: options.expectedEnvelope,
        currentEnvelope: ticket.envelope,
        noun: 'reconciliation check',
      })
      if (!expectedCheck.ok) {
        return { ok: false, error: expectedCheck.message, contextMismatch: true }
      }
    }
    if (checkpoint.status === 'quarantined' || checkpoint.quarantined === true) {
      return {
        ok: false,
        error: checkpoint.orchestration.startsWith('tag:')
          ? 'Saved tag write progress could not be read and cannot be checked automatically. Verify the tag value in Ignition before clearing this notice.'
          : 'Saved progress could not be read and cannot be checked automatically. Verify in JD Edwards before clearing this notice.',
      }
    }
    const envelopeCheck = verifySessionExecutionEnvelope({
      persisted: checkpoint.executionEnvelope,
      currentEnvelope: ticket.envelope,
      noun: 'reconciliation check',
    })
    if (!envelopeCheck.ok) {
      return { ok: false, error: envelopeCheck.message, contextMismatch: true }
    }
    return { ok: true, checkpoint }
  }

  async #runReconcileCheckCommand(options?: CheckPendingReconcileOptions): Promise<boolean> {
    const result = await this.#runWork<boolean>('reconcile', async (ticket) => {
      const checked = this.#validateReconcileCheckPreconditions(ticket, options)
      if (!checked.ok) {
        if (checked.error !== undefined) {
          const error = checked.error
          ticket.commit(() => {
            this.#reconcileCheck = { phase: 'unchecked', error }
            if (checked.contextMismatch === true) {
              this.#notice = {
                status: 'failure',
                headline: 'Reconciliation check blocked — context mismatch',
                guidance: error,
              }
            }
            this.#onChange()
          })
        }
        return false
      }
      const { checkpoint } = checked
      const recSpec = ticket.spec.orchestrations[checkpoint.bindingKey]?.reconcileBinding
      const queryBinding = recSpec ? ticket.spec.orchestrations[recSpec.bindingKey] : undefined
      if (recSpec === undefined || queryBinding?.mode !== 'query') {
        const isTagWrite = checkpoint.orchestration.startsWith('tag:')
        ticket.commit(() => {
          this.#reconcileCheck = {
            phase: 'checked',
            summary: isTagWrite
              ? 'No automatic PLC check is configured for this tag. Verify the tag value in Ignition or at the PLC before unlocking.'
              : 'No automatic JDE check is configured for this service. Verify in JD Edwards before unlocking.',
            checkedAt: this.#env.now(),
          }
          this.#onChange()
        })
        return true
      }
      return this.#executeReconcileQuery(ticket, checkpoint, recSpec, queryBinding)
    })
    return result === true
  }

  /**
   * Runs the mutation's read-only `reconcileBinding` query against live JD Edwards so the
   * operator can inspect evidence before attesting and unlocking. Verifies `SessionExecutionEnvelope`
   * BEFORE issuing the query and never auto-replays the write.
   */
  async checkPendingReconcile(options?: CheckPendingReconcileOptions): Promise<boolean> {
    return (
      (await this.executeOperatorCommand({
        kind: 'reconcile-check',
        displayedToken: options?.expectedToken,
        expectedEnvelope: options?.expectedEnvelope,
      })) === true
    )
  }

  #markOfflineReadError(message: string): void {
    this.#offlineHydration = 'error'
    this.#offlineReadError = message
    this.#notice = {
      status: 'unknown',
      headline: 'Offline outbox could not be read — writes blocked',
      guidance: message,
    }
    this.#transitionPhase({ type: 'REQUIRE_RECONCILE' })
    this.#onChange()
  }

  #startOfflineHydration(scope: EffectScope, epochTicket: SessionEpochTicket): void {
    this.#offlineHydration = 'hydrating'
    this.#offlineReadError = undefined
    this.#offlineHydrationPromise = this.#hydrateOfflineQueue(scope, epochTicket)
  }

  async #awaitOfflineHydration(): Promise<void> {
    const scope = this.#effectScope()
    if (this.#offlineHydration === 'idle' && scope !== undefined) {
      this.#startOfflineHydration(scope, this.#captureEpochTicket(scope))
    }
    if (this.#offlineHydration === 'hydrating' && this.#offlineHydrationPromise !== undefined) {
      await this.#offlineHydrationPromise
    }
  }

  async #hydrateOfflineQueue(scope: EffectScope, epochTicket: SessionEpochTicket): Promise<void> {
    try {
      const entries = await readOfflineQueueAsync(scope, this.#env)
      epochTicket.commitInScope(() => {
        this.#offlineQueue = entries
        this.#offlineHydration = 'ready'
        this.#offlineReadError = undefined
        this.#onChange()
      })
    } catch (caught: unknown) {
      epochTicket.commitInScope(() => {
        this.#markOfflineReadError(
          caught instanceof Error
            ? caught.message
            : 'Durable offline outbox storage could not be read. Writes are blocked until storage recovers.',
        )
      })
    }
  }

  /**
   * Queues an explicitly opt-in (`offlineQueueable: true`) mutation into the durable FIFO outbox.
   * Refuses non-opt-in mutations so non-idempotent JDE writes are never silently deferred.
   */
  async enqueueOfflineMutation(
    bindingKey: string,
    inputs: Readonly<Record<string, BindingExpr>>,
    item?: Record<string, unknown>,
    options?: { readonly expectedEnvelope?: SessionExecutionEnvelope | undefined },
  ): Promise<boolean> {
    return (
      (await this.executeOperatorCommand({
        kind: 'enqueue-offline',
        bindingKey,
        inputs,
        item,
        expectedEnvelope: options?.expectedEnvelope,
      })) === true
    )
  }

  /** Drains queued offline mutations in FIFO order under the unified safety gate & station lock. */
  async syncOfflineQueue(): Promise<OfflineSyncResult> {
    await this.#awaitRecoveryBarrier()
    return syncSessionOfflineQueue(this.#host)
  }

  /** Re-queues a conflicted offline entry for an explicit retry on the next sync. */
  async retryOfflineEntry(
    entryId: string,
    options?: Omit<OfflineEntryCommandOptions, 'currentEnvelope'>,
  ): Promise<boolean> {
    return (
      (await this.executeOperatorCommand({
        kind: 'reconcile-offline-retry',
        entryId,
        displayedToken: options?.expectedToken,
        expectedEnvelope: options?.expectedEnvelope,
      })) === true
    )
  }

  /** Permanently discards a conflicted or unneeded offline outbox entry. */
  async discardOfflineEntry(
    entryId: string,
    options?: Omit<OfflineEntryCommandOptions, 'currentEnvelope'>,
  ): Promise<boolean> {
    return (
      (await this.executeOperatorCommand({
        kind: 'discard-offline-entry',
        entryId,
        displayedToken: options?.expectedToken,
        expectedEnvelope: options?.expectedEnvelope,
      })) === true
    )
  }

  /** Publishes the active StackSpec to EnterpriseOne Mode A catalog via a ticket-bound operator command. */
  async publishSpec(
    options: PublishStackOptions,
    config?: StackCatalogConfig,
  ): Promise<PublishStackResult | undefined> {
    return (await this.executeOperatorCommand({
      kind: 'publish',
      options,
      config,
      expectedEnvelope: options.expectedEnvelope,
    })) as PublishStackResult | undefined
  }

  /** Rolls back a Mode A published StackSpec version via a ticket-bound operator command. */
  async rollbackSpec(
    options: RollbackStackOptions,
    config?: StackCatalogConfig,
  ): Promise<PublishStackResult | undefined> {
    return (await this.executeOperatorCommand({
      kind: 'rollback',
      options,
      config,
      expectedEnvelope: options.expectedEnvelope,
    })) as PublishStackResult | undefined
  }

  #runDismissCommand(target: 'notice' | 'bulk-summary'): true {
    if (target === 'notice') {
      if (this.#notice !== undefined) {
        this.#notice = undefined
        this.#onChange()
      }
      return true
    }
    if (this.#bulkSummary !== undefined) {
      this.#bulkSummary = undefined
      this.#onChange()
    }
    return true
  }

  /**
   * Single ticket-bound entry point for durable operator commands (`reconcile`, `discard`,
   * `enqueue-offline`, `publish`, `rollback`) and strictly view-only `dismiss` actions.
   * Every durable command verifies displayed token, expected/persisted execution envelope,
   * and explicit verdict, applying view updates strictly through `ticket.commit(...)`.
   */
  async executeOperatorCommand(command: SessionOperatorCommand): Promise<unknown> {
    switch (command.kind) {
      case 'dismiss':
        return this.#runDismissCommand(command.target)
      case 'reconcile-check':
        return this.#runReconcileCheckCommand({
          expectedToken: command.displayedToken,
          expectedEnvelope: command.expectedEnvelope,
        })
      case 'reconcile-checkpoint':
        return this.#runAcknowledgeReconcileCommand({
          verdict: command.verdict,
          expectedToken: command.displayedToken,
          expectedEnvelope: command.expectedEnvelope,
          evidence: command.evidence,
          message: command.message,
        })
      case 'reconcile-bulk':
        return this.#runAcknowledgeRecoveredBulkCommand({
          verdict: command.verdict,
          expectedToken: command.displayedToken,
          expectedEnvelope: command.expectedEnvelope,
          message: command.message,
        })
      case 'reconcile-transaction':
        return resolveSessionUnconfirmedJournalStep(
          this.#host,
          command.runId,
          command.resolution,
          command.confirmedOutput,
          {
            expectedToken: command.displayedToken,
            expectedEnvelope: command.expectedEnvelope,
          },
        )
      case 'discard-transaction':
        return discardSessionJournalRun(this.#host, command.runId, {
          expectedToken: command.displayedToken,
          expectedEnvelope: command.expectedEnvelope,
          verdict: command.verdict,
        })
      case 'reconcile-offline-retry':
        return retrySessionOfflineEntry(this.#host, command.entryId, {
          expectedToken: command.displayedToken,
          expectedEnvelope: command.expectedEnvelope,
        })
      case 'discard-offline-entry':
        return discardSessionOfflineEntry(this.#host, command.entryId, {
          expectedToken: command.displayedToken,
          expectedEnvelope: command.expectedEnvelope,
        })
      case 'enqueue-offline':
        await this.#awaitOfflineHydration()
        return enqueueSessionOfflineMutation(
          this.#host,
          command.bindingKey,
          command.inputs,
          command.item,
          { expectedEnvelope: command.expectedEnvelope },
        )
      case 'publish':
        return this.#runPublishCatalogCommand(
          command.options,
          command.config,
          command.expectedEnvelope,
        )
      case 'rollback':
        return this.#runRollbackCatalogCommand(
          command.options,
          command.config,
          command.expectedEnvelope,
        )
      default:
        return assertNever(command)
    }
  }

  async #runPublishCatalogCommand(
    options: PublishStackOptions,
    config: StackCatalogConfig | undefined,
    expectedEnvelope: SessionExecutionEnvelope | undefined,
  ): Promise<PublishStackResult | undefined> {
    return this.#runWork('work', async (ticket) => {
      const res = await publishJdeStackSpec(
        ticket.e1.client,
        ticket.spec,
        {
          ...options,
          env: options.env ?? this.#env,
          admit: () => ticket.isCurrent() && (options.admit?.() ?? true),
          expectedEnvelope: expectedEnvelope ?? options.expectedEnvelope,
          currentEnvelope: ticket.envelope,
        },
        config,
      )
      ticket.commit(() => {
        this.#notice = {
          status: res.status,
          headline:
            res.status === 'success'
              ? `Published "${ticket.spec.meta.title}"`
              : 'EnterpriseOne publish needs attention',
          guidance: res.message,
        }
        this.#onChange()
      })
      return res
    })
  }

  async #runRollbackCatalogCommand(
    options: RollbackStackOptions,
    config: StackCatalogConfig | undefined,
    expectedEnvelope: SessionExecutionEnvelope | undefined,
  ): Promise<PublishStackResult | undefined> {
    return this.#runWork('work', async (ticket) => {
      const res = await rollbackJdeStackVersion(
        ticket.e1.client,
        {
          ...options,
          role: options.role.trim() || ticket.e1.user.role?.trim() || '*ALL',
          env: options.env ?? this.#env,
          admit: () => ticket.isCurrent() && (options.admit?.() ?? true),
          expectedEnvelope: expectedEnvelope ?? options.expectedEnvelope,
          currentEnvelope: ticket.envelope,
        },
        config,
      )
      ticket.commit(() => {
        this.#notice = {
          status: res.status,
          headline:
            res.status === 'success'
              ? `Rolled back "${options.stackId}"`
              : 'EnterpriseOne rollback needs attention',
          guidance: res.message,
        }
        this.#onChange()
      })
      return res
    })
  }

  #validateReconcileAckEnvelopes(
    ticket: SessionWorkTicket,
    checkpoint: MutationCheckpoint,
    verdict: MutationReconcileVerdict,
    expectedEnvelope: SessionExecutionEnvelope | undefined,
  ): string | undefined {
    if (expectedEnvelope !== undefined) {
      const expectedCheck = verifySessionExecutionEnvelope({
        persisted: expectedEnvelope,
        currentEnvelope: ticket.envelope,
        noun: 'mutation reconciliation',
      })
      if (!expectedCheck.ok) {
        return expectedCheck.message
      }
    }
    const isQuarantined = checkpoint.status === 'quarantined' || checkpoint.quarantined === true
    if (isQuarantined) {
      return undefined
    }
    const persistedCheck = verifySessionExecutionEnvelope({
      persisted: checkpoint.executionEnvelope,
      currentEnvelope: ticket.envelope,
      noun: 'mutation reconciliation',
    })
    return persistedCheck.ok ? undefined : persistedCheck.message
  }

  #validateReconcileAckRequest(
    ticket: SessionWorkTicket,
    options: AcknowledgeReconcileOptions | undefined,
  ):
    | {
        readonly ok: true
        readonly checkpoint: MutationCheckpoint
        readonly tokenKey: string
        readonly verdict: MutationReconcileVerdict
      }
    | { readonly ok: false; readonly guidance?: string | undefined } {
    const checkpoint = this.#pendingReconcile
    if (checkpoint === undefined) {
      return { ok: false }
    }
    const tokenKey = mutationCheckpointTokenKey(checkpoint)
    if (tokenKey === undefined) {
      return {
        ok: false,
        guidance:
          'Unconfirmed checkpoint is missing a valid claim token; reload before continuing.',
      }
    }
    const expectedToken = options?.expectedToken
    if (expectedToken === undefined) {
      return {
        ok: false,
        guidance: 'Reconciliation requires the displayed (scopeKey, attemptId, revision) token.',
      }
    }
    if (
      `${expectedToken.scopeKey}\0${expectedToken.attemptId}\0${expectedToken.revision}` !==
      tokenKey
    ) {
      return { ok: false }
    }
    const verdict = options?.verdict
    if (!isValidReconcileVerdict(verdict)) {
      return {
        ok: false,
        guidance:
          'Select an explicit reconciliation verdict ("confirmed", "absent", or "discard-quarantined") before unlocking.',
      }
    }
    const envelopeError = this.#validateReconcileAckEnvelopes(
      ticket,
      checkpoint,
      verdict,
      options?.expectedEnvelope,
    )
    if (envelopeError !== undefined) {
      return { ok: false, guidance: envelopeError }
    }
    return { ok: true, checkpoint, tokenKey, verdict }
  }

  async #runAcknowledgeReconcileCommand(
    options: AcknowledgeReconcileOptions | undefined,
  ): Promise<boolean> {
    const result = await this.#runWork<boolean>('reconcile', async (ticket) => {
      const validated = this.#validateReconcileAckRequest(ticket, options)
      if (!validated.ok) {
        if (validated.guidance !== undefined) {
          const guidance = validated.guidance
          ticket.commit(() => {
            this.#reconcileCheck = { ...this.#reconcileCheck, error: guidance }
            this.#notice = {
              status: 'unknown',
              headline: 'Could not unlock unconfirmed update',
              guidance,
            }
            this.#onChange()
          })
        }
        return false
      }
      try {
        const recovery = await resolveMutationCheckpointAsync({
          checkpoint: validated.checkpoint,
          verdict: validated.verdict,
          currentEnvelope: ticket.envelope,
          expectedEnvelope: options?.expectedEnvelope,
          evidence: options?.evidence,
          message: options?.message ?? this.#reconcileCheck.summary,
          env: this.#env,
        })
        if (!recovery.resolved) {
          throw new WriterMayBeLiveError(recovery.retryAfterMs)
        }
      } catch (caught: unknown) {
        const guidance = caught instanceof Error ? caught.message : String(caught)
        ticket.commit(() => {
          this.#reconcileCheck = { ...this.#reconcileCheck, error: guidance }
          this.#notice = {
            status: 'unknown',
            headline: 'Could not unlock unconfirmed update',
            guidance,
          }
          this.#onChange()
          if (caught instanceof AttemptConflictError && ticket.effectScope !== undefined) {
            void this.#checkAsyncMutationCheckpoint(
              ticket.effectScope,
              this.#captureEpochTicket(ticket.effectScope),
            )
          }
        })
        return false
      }
      return (
        ticket.commit(() => {
          if (!this.#matchesActiveReconcileToken(validated.tokenKey)) {
            return false
          }
          this.#pendingReconcile = undefined
          this.#reconcileCheck = INITIAL_RECONCILE_CHECK
          return true
        }) === true
      )
    })
    return result === true
  }

  /**
   * Resolves the pending unconfirmed mutation checkpoint strictly bound to its immutable
   * `(scopeKey, attemptId, revision)` claim token, active `SessionExecutionEnvelope`, and
   * explicit operator verdict (`'confirmed' | 'absent' | 'discard-quarantined'`),
   * unlocking the UI ONLY after revision-checked durable resolution succeeds.
   */
  async acknowledgeReconcile(options: AcknowledgeReconcileOptions): Promise<boolean> {
    return (
      (await this.executeOperatorCommand({
        kind: 'reconcile-checkpoint',
        displayedToken: options?.expectedToken,
        expectedEnvelope: options?.expectedEnvelope,
        verdict: options?.verdict,
        evidence: options?.evidence,
        message: options?.message,
      })) === true
    )
  }

  /** Checks whether navigation to `cardId` is allowed by the card's declarative `guard`. */
  canNavigateTo(cardId: string): {
    readonly allowed: boolean
    readonly reason?: string | undefined
  } {
    const card = this.#spec?.cards.find((candidate) => candidate.id === cardId)
    if (card?.guard === undefined) {
      return { allowed: true }
    }
    const ctx = this.context()
    if (evaluatePredicate(card.guard.allow, ctx)) {
      return { allowed: true }
    }
    const reason =
      evaluateText(card.guard.message, ctx).trim() ||
      `Complete the required step before opening ${card.title}.`
    return { allowed: false, reason }
  }

  async #checkBulkRecovery(scope: EffectScope, epochTicket: SessionEpochTicket): Promise<void> {
    let recovered: BulkLedgerRecord | undefined
    try {
      recovered = await readWhileBulkIdle(
        scope,
        () => readBulkLedgerAsync(scope, this.#env),
        this.#env,
      )
    } catch (caught: unknown) {
      epochTicket.commitInScope(() => {
        const error = caught instanceof Error ? caught.message : 'Bulk recovery storage unreadable.'
        this.#bulkRecovery = { state: 'error', error }
        this.#notice = this.#hydrationBlockingNotice('bulk recovery')
        this.#transitionPhase({ type: 'REQUIRE_RECONCILE' })
        this.#onChange()
      })
      return
    }
    epochTicket.commitInScope(() => {
      this.#bulkRecovery = { state: 'ready' }
    })
    if (recovered !== undefined) {
      epochTicket.commitInScope(() => {
        this.#recoveredBulk = recovered
        this.#transitionPhase({ type: 'REQUIRE_RECONCILE' })
        this.#onChange()
      })
    }
  }

  #maybeReleaseReconcilePhase(): void {
    if (
      sessionPhaseOf(this.#fsm) === 'reconciling' &&
      this.#pendingReconcile === undefined &&
      this.#recoveredBulk === undefined &&
      !this.#journalRuns.some((run) => run.status === 'paused_unconfirmed')
    ) {
      this.#transitionPhase({ type: 'ACK_RECONCILE' })
    }
  }

  async #runAcknowledgeRecoveredBulkCommand(
    options: AcknowledgeRecoveredBulkOptions,
  ): Promise<boolean> {
    const expectedKey = `${options.expectedToken.scopeKey}\0${options.expectedToken.attemptId}\0${options.expectedToken.revision}`
    const result = await this.#runWork<boolean>('reconcile', async (ticket) => {
      const recovered = this.#recoveredBulk
      if (recovered === undefined || bulkLedgerTokenKey(recovered) !== expectedKey) {
        return false
      }
      try {
        const recovery = await resolveBulkLedgerAsync({
          ledger: recovered,
          verdict: options.verdict,
          currentEnvelope: ticket.envelope,
          expectedEnvelope: options.expectedEnvelope,
          message: options.message,
          env: this.#env,
        })
        if (!recovery.resolved) {
          throw new WriterMayBeLiveError(recovery.retryAfterMs)
        }
      } catch (caught: unknown) {
        const detail = caught instanceof Error ? caught.message : String(caught)
        ticket.commit(() => {
          this.#notice = {
            status: 'failure',
            headline: 'Could not resolve recovered batch notice',
            guidance: `${detail} The batch lock stays active until resolved.`,
          }
          this.#onChange()
        })
        return false
      }
      return (
        ticket.commit(() => {
          if (
            this.#recoveredBulk !== undefined &&
            bulkLedgerTokenKey(this.#recoveredBulk) === expectedKey
          ) {
            this.#recoveredBulk = undefined
          }
          return true
        }) === true
      )
    })
    return result === true
  }

  /**
   * Resolves a blocking recovered bulk ledger strictly bound to its immutable
   * `(scopeKey, attemptId, revision)` claim token, active `SessionExecutionEnvelope`, and
   * explicit operator verdict, routed through `executeOperatorCommand`.
   */
  async acknowledgeRecoveredBulk(options: AcknowledgeRecoveredBulkOptions): Promise<boolean> {
    return (
      (await this.executeOperatorCommand({
        kind: 'reconcile-bulk',
        displayedToken: options.expectedToken,
        expectedEnvelope: options.expectedEnvelope,
        verdict: options.verdict,
        message: options.message,
      })) === true
    )
  }

  /**
   * Dismisses the ephemeral batch summary panel strictly in view state.
   * Never disposes or alters durable bulk ledgers or journal records.
   */
  dismissBulkSummary(): void {
    void this.executeOperatorCommand({ kind: 'dismiss', target: 'bulk-summary' })
  }

  #clearFieldError(key: string): void {
    if (key in this.#fieldErrors) {
      const nextErrors = { ...this.#fieldErrors }
      delete nextErrors[key]
      this.#fieldErrors = nextErrors
    }
  }

  #applyGs1ScanMapping(
    field: FormFieldSpec,
    rawScan: string,
    classified: ClassifiedScan,
    nextState: Record<string, unknown>,
    clearedKeys: string[],
  ): boolean {
    if (field.gs1Map === undefined) {
      return true
    }
    const parsedGs1 = parseGs1Barcode(rawScan)
    if (parsedGs1 === undefined) {
      return false
    }
    for (const [aiCode, destKey] of Object.entries(field.gs1Map)) {
      const cleanKey = destKey.trim()
      if (cleanKey === '') {
        continue
      }
      const aiValue = parsedGs1.ais[aiCode]
      nextState[cleanKey] = typeof aiValue === 'string' ? aiValue : ''
      clearedKeys.push(cleanKey)
    }
    if (classified.label === undefined) {
      nextState[`__scan_class_${field.id}`] = { label: 'GS1-128', tone: 'success' }
    }
    return true
  }

  #applyBranchPlantChange(clean: string | undefined, notify: boolean): void {
    this.#branchPlant = clean
    const nextEnvelope = this.#buildActiveEnvelope(this.#spec, this.#e1, clean)
    if (nextEnvelope !== undefined) {
      this.#activeEnvelopeKey = sessionEnvelopeIdentityKey(nextEnvelope)
    }
    this.#advanceEpoch()
    this.#runSeq += 1
    this.#activeDraftScopeKey = ''
    this.#draftRevision = 0
    this.#pendingDraft = undefined
    this.#draftError = undefined
    this.#activeSnapshots.clear()
    this.#offlineSnapshotNeedsFreshness = false
    this.#pendingReconcile = undefined
    this.#reconcileCheck = INITIAL_RECONCILE_CHECK
    this.#checkpointHydration = 'idle'
    this.#checkpointReadError = undefined
    this.#checkpointHydrationPromise = undefined
    this.#recoveredBulk = undefined
    this.#bulkRecovery = { state: 'idle' }
    this.#offlineQueue = []
    this.#offlineHydration = 'idle'
    this.#offlineReadError = undefined
    this.#offlineHydrationPromise = undefined
    this.#journalRuns = []
    this.#journalHydration = 'idle'
    this.#journalCorruptMessage = undefined
    this.#journalHydrationPromise = undefined
    const spec = this.#spec
    for (const k of this.#scopedQueryStateKeys) {
      const s = spec ? clearStaleSelectionsForStateKey(this.#state, k, spec) : { ...this.#state }
      if (spec && Object.hasOwn(spec.initialState, k)) {
        s[k] = spec.initialState[k]
      } else {
        delete s[k]
      }
      this.#state = s
    }
    this.#scopedQueryStateKeys.clear()
    this.#tableBaselines.clear()
    this.#editedTableRows.clear()
    this.#nextPageLinks.clear()
    this.#stateRevision += 1
    this.#resourceSignatures.clear()
    this.#resourceCache.clear()
    this.#transitionPhase({ type: 'CHANGE_CONTEXT' })
    if (!notify) {
      return
    }
    const epochTicket = this.#captureEpochTicket()
    if (this.#spec !== undefined) {
      this.#hydrateEffectsForCurrentScope(epochTicket)
      if (this.#spec.meta.draft !== undefined) {
        void this.#hydrateDraftForCurrentScope(epochTicket)
      }
      this.#evaluateReactiveResources()
    }
    this.#onChange()
  }

  /** Sets the verified EnterpriseOne Branch/Plant (`MCU`) used to scope drafts, caches, and pending effects. */
  setBranchPlant(branchPlant: string | undefined): void {
    const clean = branchPlant?.trim() || undefined
    if (this.#branchPlant === clean) {
      return
    }
    this.#operatingContext = { ...this.#operatingContext, branchPlant: clean }
    this.#applyBranchPlantChange(clean, true)
  }

  /** Synchronizes host operating context silently during render without invoking `onChange`; returns true if branch scope changed. */
  syncOperatingContext(next: HostOperatingContext | undefined): boolean {
    const incoming = next ?? {}
    const nextBranch = incoming.branchPlant?.trim() || undefined
    const normalized: HostOperatingContext =
      nextBranch !== undefined
        ? { ...incoming, branchPlant: nextBranch }
        : { ...incoming, branchPlant: undefined }
    if (sameOperatingContext(this.#operatingContext, normalized)) {
      return false
    }
    const prevBranch = this.#branchPlant
    this.#operatingContext = normalized
    if (prevBranch !== nextBranch) {
      this.#applyBranchPlantChange(nextBranch, false)
      return true
    }
    return false
  }

  /** Re-hydrates branch-scoped effects, drafts, and reactive resources after a silent `syncOperatingContext` branch change. */
  hydrateCurrentBranchScope(): void {
    if (this.#spec === undefined) {
      return
    }
    const epochTicket = this.#captureEpochTicket()
    this.#hydrateEffectsForCurrentScope(epochTicket)
    if (this.#spec.meta.draft !== undefined) {
      void this.#hydrateDraftForCurrentScope(epochTicket)
    }
    this.#evaluateReactiveResources()
  }

  /** Synchronizes host-owned operating context (branch/plant, authorized branches, entitlements, work center). */
  setOperatingContext(next: HostOperatingContext | undefined): void {
    const incoming = next ?? {}
    const nextBranch = incoming.branchPlant?.trim() || undefined
    const normalized: HostOperatingContext =
      nextBranch !== undefined
        ? { ...incoming, branchPlant: nextBranch }
        : { ...incoming, branchPlant: undefined }
    if (sameOperatingContext(this.#operatingContext, normalized)) {
      return
    }
    const prevBranch = this.#branchPlant
    this.#operatingContext = normalized
    if (prevBranch !== nextBranch) {
      this.#applyBranchPlantChange(nextBranch, true)
      return
    }
    this.#onChange()
  }

  /** Switches active Branch/Plant among host-authorized branches (preserving leading zeros); fails closed if unauthorized or busy. */
  switchBranchPlant(branchPlant: string): boolean {
    if (this.#isBusy) {
      return false
    }
    const clean = branchPlant.trim()
    if (clean === '') {
      return false
    }
    const authorized = this.#operatingContext.authorizedBranches
    if (
      authorized !== undefined &&
      authorized.length > 0 &&
      !authorized.some((option) => option.code.trim() === clean)
    ) {
      return false
    }
    this.setBranchPlant(clean)
    return true
  }

  #resolveActiveDraftScopeKey(): string | undefined {
    const spec = this.#spec
    const draft = spec?.meta.draft
    const e1 = this.#e1
    if (spec === undefined || draft === undefined || e1 === undefined) {
      return undefined
    }
    const docScope =
      draft.scopeKey !== undefined ? evaluateText(draft.scopeKey, this.context()).trim() : undefined
    return buildStackScopeKey(
      resolveStackScope({
        environment: e1.user.environment,
        userId: e1.user.userId,
        branchPlant: this.#branchPlant,
        stackId: spec.meta.id,
        docScope: docScope || undefined,
      }),
    )
  }

  async #hydrateDraftForCurrentScope(epochTicket: SessionEpochTicket): Promise<void> {
    const draft = this.#spec?.meta.draft
    const scopeKey = this.#resolveActiveDraftScopeKey()
    if (draft === undefined || scopeKey === undefined) {
      return
    }
    this.#activeDraftScopeKey = scopeKey
    const result = await readStackDraftAsync(scopeKey, this.#env)
    if (!epochTicket.isCurrent() || this.#resolveActiveDraftScopeKey() !== scopeKey) {
      return
    }
    if (result.status === 'corrupt') {
      this.#draftError = result.message
      this.#onChange()
      return
    }
    if (result.status !== 'ready') {
      return
    }
    this.#draftError = undefined
    if (draft.resume === 'auto') {
      this.#state = { ...this.#state, ...result.record.values }
      this.#stateRevision += 1
      this.#draftRevision = result.record.revision
      this.#pendingDraft = undefined
      this.#onChange()
      this.#evaluateReactiveResources()
      return
    }
    this.#pendingDraft = result.record
    this.#onChange()
  }

  /** Applies the pending recovered draft snapshot to session state and adopts its revision. */
  resumePendingDraft(): void {
    const draft = this.#pendingDraft
    if (draft === undefined) {
      return
    }
    this.#state = { ...this.#state, ...draft.values }
    this.#stateRevision += 1
    this.#draftRevision = draft.revision
    this.#pendingDraft = undefined
    this.#draftError = undefined
    this.#dirty = true
    this.#onChange()
    this.#evaluateReactiveResources()
  }

  /** Discards a pending recovered draft snapshot and removes it from durable storage. */
  async discardPendingDraft(): Promise<void> {
    const scopeKey = this.#pendingDraft?.scopeKey ?? this.#resolveActiveDraftScopeKey()
    this.#pendingDraft = undefined
    this.#draftRevision = 0
    this.#draftError = undefined
    if (scopeKey !== undefined) {
      await clearStackDraftAsync(scopeKey, this.#env)
    }
    this.#onChange()
  }

  /** Clears the current scope's persisted draft without resetting unrelated state. */
  async clearDraft(): Promise<void> {
    const scopeKey = this.#resolveActiveDraftScopeKey()
    this.#pendingDraft = undefined
    this.#draftRevision = 0
    this.#draftError = undefined
    if (scopeKey !== undefined) {
      await clearStackDraftAsync(scopeKey, this.#env)
    }
    this.#onChange()
  }

  #scheduleDraftPersist(changedKey?: string): void {
    const spec = this.#spec
    const draft = spec?.meta.draft
    if (spec === undefined || draft === undefined) {
      return
    }
    const scopeKey = this.#resolveActiveDraftScopeKey()
    if (scopeKey === undefined) {
      return
    }
    if (scopeKey !== this.#activeDraftScopeKey) {
      this.#activeDraftScopeKey = scopeKey
      this.#draftRevision = 0
      this.#pendingDraft = undefined
      this.#draftError = undefined
      void this.#hydrateDraftForCurrentScope(this.#captureEpochTicket())
      return
    }
    if (changedKey !== undefined && !draft.keys.includes(changedKey)) {
      return
    }
    if (this.#pendingDraft !== undefined) {
      return
    }
    const values: Record<string, unknown> = {}
    for (const key of draft.keys) {
      if (key in this.#state) {
        values[key] = this.#state[key]
      }
    }
    const epochTicket = this.#captureEpochTicket()
    this.#draftWriteQueue = this.#draftWriteQueue.then(async () => {
      if (!epochTicket.isCurrent() || this.#activeDraftScopeKey !== scopeKey) {
        return
      }
      const res = await writeStackDraftAsync({
        scopeKey,
        stackId: spec.meta.id,
        values,
        expectedRevision: this.#draftRevision,
        revisioned: draft.revisioned,
        maxBytes: draft.maxBytes,
        env: this.#env,
      })
      epochTicket.commit(() => {
        if (res.ok) {
          this.#draftRevision = res.record.revision
          this.#draftError = undefined
        } else {
          this.#draftError = res.message
          this.#onChange()
        }
      })
    })
  }

  /** Resolves when all queued draft persistence writes have completed. */
  async flushDraftWrites(): Promise<void> {
    await this.#draftWriteQueue
  }

  /** Returns the currently active card, drawer, and in-card tab scope owned by this session. */
  get activeScope(): ActiveInteractionScope {
    return {
      cardId: this.#currentCardId,
      drawerCardId: this.#drawerCardId,
      activeTabs: this.#activeTabs,
    }
  }

  /** Returns the active tab key for container `blockId`, or `undefined` if using the default pane. */
  activeTabFor(blockId: string): string | undefined {
    return this.#activeTabs[blockId]
  }

  /** Switches an in-card tab container without resetting validation, notices, or `onEnter` lifecycle. */
  setActiveTab(blockId: string, tabKey: string): void {
    if (this.#activeTabs[blockId] === tabKey) {
      return
    }
    this.#activeTabs = { ...this.#activeTabs, [blockId]: tabKey }
    this.#cancelPendingScans()
    this.#onChange()
  }

  #cancelPendingScans(): void {
    this.#scanScopeVersion += 1
    if (this.#scanQueue.length === 0) {
      return
    }
    const pending = this.#scanQueue
    this.#scanQueue = []
    for (const entry of pending) {
      entry.resolve(undefined)
    }
  }

  /**
   * Queues a hardware/external barcode scan in strict FIFO order tied to the current card/tab scope.
   * Scans waiting in the queue are cancelled cleanly if the active card, drawer, tab, or session changes.
   */
  routeScan(barcode: string): Promise<ClassifiedScan | undefined> {
    if (this.#disposed || this.#spec === undefined) {
      return Promise.resolve(undefined)
    }
    const scopeVersion = this.#scanScopeVersion
    return new Promise<ClassifiedScan | undefined>((resolve) => {
      this.#scanQueue.push({ barcode, scopeVersion, resolve })
      if (!this.#scanDraining) {
        void this.#drainScanQueue()
      }
    })
  }

  async #drainScanQueue(): Promise<void> {
    if (this.#scanDraining) {
      return
    }
    this.#scanDraining = true
    try {
      while (this.#scanQueue.length > 0) {
        const entry = this.#scanQueue.shift()
        if (entry === undefined) {
          continue
        }
        if (this.#disposed || entry.scopeVersion !== this.#scanScopeVersion) {
          entry.resolve(undefined)
          continue
        }
        const activeCardId = this.#drawerCardId ?? this.#currentCardId
        const activeCard = this.#spec?.cards.find((card) => card.id === activeCardId)
        const scanField =
          activeCard !== undefined
            ? findActiveScanField(activeCard.blocks, this.context(), this.#activeTabs)
            : undefined
        if (scanField === undefined) {
          entry.resolve(undefined)
          continue
        }
        const result = await this.submitScan(scanField, entry.barcode)
        entry.resolve(result)
      }
    } finally {
      this.#scanDraining = false
    }
  }

  /**
   * Handles a hardware keyboard-wedge or simulated barcode scan on a `scan` field.
   * Evaluates `accumulateSuffix`, applies Tier-1 `scanRules` classification/routing, GS1-128 AI extraction,
   * and executes matched + field `onScan` actions.
   */
  async submitScan(field: FormFieldSpec, rawText: string): Promise<ClassifiedScan | undefined> {
    const submission = evaluateScanSubmission(rawText, field.accumulateSuffix)
    if (submission.kind === 'ignore') {
      return undefined
    }
    if (submission.kind === 'accumulate') {
      this.setState(field.stateKey, rawText)
      return undefined
    }
    const classified = classifyScannedBarcode(submission.value, field.scanRules)
    const targetKey = classified.targetStateKey ?? field.stateKey
    const nextState: Record<string, unknown> = {
      ...this.#state,
      [targetKey]: classified.value,
      [`__scan_class_${field.id}`]: classified.label
        ? { label: classified.label, tone: classified.tone ?? 'info' }
        : undefined,
    }
    const clearedKeys = [targetKey]
    if (!this.#applyGs1ScanMapping(field, submission.value, classified, nextState, clearedKeys)) {
      this.setState(`__scan_class_${field.id}`, {
        label: 'Incomplete GS1 scan. Scan the full label again.',
        tone: 'warning',
      })
      return undefined
    }
    if (field.clearOnScan === true) {
      nextState[field.stateKey] = ''
    } else if (targetKey !== field.stateKey) {
      nextState[field.stateKey] = classified.value
    }
    this.#state = nextState
    this.#stateRevision += 1
    this.#dirty = true
    this.#lastScannedValue = classified.value
    clearedKeys.forEach((key) => this.#clearFieldError(key))
    this.#clearFieldError(field.stateKey)
    this.#onChange()
    await this.#runPostScanActions(classified, field)
    return classified
  }

  async #runPostScanActions(classified: ClassifiedScan, field: FormFieldSpec): Promise<void> {
    const combined: StackAction[] = [...(classified.onMatch ?? []), ...(field.onScan ?? [])]
    if (combined.length > 0) {
      await this.runActions(combined)
    }
  }

  /** Retries only rows that returned a definitive failure; never auto-retries unconfirmed rows. */
  retryFailedBulkRows(): void {
    retrySessionFailedBulkRows(this.#host)
  }

  context(item?: Record<string, unknown>): EvalContext {
    return {
      state: this.#state,
      user: this.#e1?.user ?? { userId: '' },
      roles: this.#activeRoles,
      item,
      lastResponse: this.#lastResponse,
      tags: this.#tagSnapshot(),
      tagSpecs: this.#spec?.tags,
      derivedDefs: this.#spec?.derived,
      operatingContext: this.#operatingContext,
    }
  }

  setState(key: string, value: unknown): void {
    const baseState = key.startsWith('__')
      ? this.#state
      : clearStaleSelectionsForStateKey(this.#state, key, this.#spec)
    this.#state = { ...baseState, [key]: value }
    this.#tableBaselines.delete(key)
    this.#editedTableRows.delete(key)
    if (!key.startsWith('__')) {
      this.#stateRevision += 1
      this.#dirty = true
      this.#scheduleDraftPersist(key)
    }
    if (key in this.#fieldErrors) {
      const nextErrors = { ...this.#fieldErrors }
      delete nextErrors[key]
      this.#fieldErrors = nextErrors
    }
    if (this.#formErrors.length > 0) {
      this.#formErrors = []
    }
    this.#onChange()
    if (!key.startsWith('__')) {
      this.#evaluateReactiveResources()
    }
  }

  /** Updates a form field and runs any read-only cascading `onChange` actions. */
  setFieldValue(field: FormFieldSpec, value: unknown): void {
    this.setState(field.stateKey, value)
    if (this.#spec === undefined || field.onChange === undefined || field.onChange.length === 0) {
      return
    }
    const safeActions = filterReadOnlyActions(this.#spec, field.onChange)
    if (safeActions.length > 0) {
      void this.runActions(safeActions)
    }
  }

  #ensureTableBaseline(rowsPath: string, existing: readonly unknown[]): void {
    if (!this.#tableBaselines.has(rowsPath)) {
      this.#tableBaselines.set(rowsPath, [...existing])
    }
  }

  #markEditedRows(rowsPath: string, indices: readonly number[]): void {
    let set = this.#editedTableRows.get(rowsPath)
    if (set === undefined) {
      set = new Set<number>()
      this.#editedTableRows.set(rowsPath, set)
    }
    for (const idx of indices) {
      set.add(idx)
    }
  }

  /** Restores an editable grid to its pre-edit snapshot and clears modified-row highlights. */
  revertTableEdits(rowsPath: string): void {
    const baseline = this.#tableBaselines.get(rowsPath)
    if (baseline === undefined) {
      return
    }
    const baseState = clearStaleSelectionsForStateKey(this.#state, rowsPath, this.#spec)
    this.#state = { ...baseState, [rowsPath]: [...baseline] }
    this.#stateRevision += 1
    this.#tableBaselines.delete(rowsPath)
    this.#editedTableRows.delete(rowsPath)
    this.#onChange()
  }

  /** Appends a new editable row to a state array for multi-line repeating grid entry. */
  addTableRow(rowsPath: string, template?: Readonly<Record<string, LiteralValue>>): void {
    if (rowsPath === '__proto__' || rowsPath === 'constructor' || rowsPath === 'prototype') {
      return
    }
    const existing: unknown = this.#state[rowsPath]
    const rows: readonly unknown[] = Array.isArray(existing) ? (existing as readonly unknown[]) : []
    this.#ensureTableBaseline(rowsPath, rows)
    const newRow: Record<string, unknown> = template ? { ...template } : {}
    this.#state = { ...this.#state, [rowsPath]: [...rows, newRow] }
    this.#stateRevision += 1
    this.#markEditedRows(rowsPath, [rows.length])
    this.#dirty = true
    this.#onChange()
  }

  /** Removes a row at `rowIndex` from a state array for multi-line repeating grid entry. */
  deleteTableRow(rowsPath: string, rowIndex: number): void {
    if (
      rowsPath === '__proto__' ||
      rowsPath === 'constructor' ||
      rowsPath === 'prototype' ||
      rowIndex < 0
    ) {
      return
    }
    const existing: unknown = this.#state[rowsPath]
    if (!Array.isArray(existing) || rowIndex >= existing.length) {
      return
    }
    this.#ensureTableBaseline(rowsPath, existing as readonly unknown[])
    const nextRows = existing.filter((_: unknown, idx: number) => idx !== rowIndex)
    const prevEdited = this.#editedTableRows.get(rowsPath)
    if (prevEdited !== undefined) {
      const shifted = new Set<number>()
      for (const idx of prevEdited) {
        if (idx < rowIndex) {
          shifted.add(idx)
        } else if (idx > rowIndex) {
          shifted.add(idx - 1)
        }
      }
      this.#editedTableRows.set(rowsPath, shifted)
    }
    const baseState = clearStaleSelectionsForStateKey(this.#state, rowsPath, this.#spec)
    this.#state = { ...baseState, [rowsPath]: nextRows }
    this.#stateRevision += 1
    this.#dirty = true
    this.#scheduleDraftPersist(rowsPath)
    this.#onChange()
  }

  clearActivity(): void {
    if (this.#activity.length === 0) {
      return
    }
    this.#activity = []
    this.#onChange()
  }

  #recordActivity(entry: Omit<ActivityLogEntry, 'id' | 'timestamp'>): void {
    const next: ActivityLogEntry = {
      ...entry,
      id: ++this.#activitySeq,
      timestamp: new Date(this.#env.now()).toISOString(),
    }
    this.#activity = [next, ...this.#activity].slice(0, MAX_ACTIVITY_ENTRIES)
  }

  /** Closes the slide-over detail drawer while preserving the underlying card and scroll position. */
  closeDrawer(): void {
    if (this.#drawerCardId === undefined) {
      return
    }
    this.#drawerCardId = undefined
    this.#cancelPendingScans()
    this.#onChange()
    this.#evaluateReactiveResources()
  }

  /** Edits a single cell in a state row array so operators can fix values before bulk submission. */
  updateTableCell(rowsPath: string, rowIndex: number, columnKey: string, value: unknown): void {
    if (
      columnKey === '__proto__' ||
      columnKey === 'constructor' ||
      columnKey === 'prototype' ||
      rowIndex < 0
    ) {
      return
    }
    const existing: unknown = this.#state[rowsPath]
    if (!Array.isArray(existing) || rowIndex >= existing.length) {
      return
    }
    const rows = existing as readonly unknown[]
    const currentRow: unknown = rows[rowIndex]
    if (typeof currentRow !== 'object' || currentRow === null || Array.isArray(currentRow)) {
      return
    }
    this.#ensureTableBaseline(rowsPath, rows)
    const nextRows = rows.map((row, idx): unknown =>
      idx === rowIndex ? { ...(row as Record<string, unknown>), [columnKey]: value } : row,
    )
    this.#state = { ...this.#state, [rowsPath]: nextRows }
    this.#stateRevision += 1
    this.#markEditedRows(rowsPath, [rowIndex])
    this.#dirty = true
    this.#scheduleDraftPersist(rowsPath)
    this.#onChange()
  }

  /** Updates one editable column across multiple selected row indices in a single pass. */
  bulkUpdateTableCells(
    rowsPath: string,
    rowIndices: readonly number[],
    columnKey: string,
    value: unknown,
  ): void {
    if (
      columnKey === '__proto__' ||
      columnKey === 'constructor' ||
      columnKey === 'prototype' ||
      rowIndices.length === 0
    ) {
      return
    }
    const existing: unknown = this.#state[rowsPath]
    if (!Array.isArray(existing)) {
      return
    }
    const targets = new Set(rowIndices)
    const rows = existing as readonly unknown[]
    this.#ensureTableBaseline(rowsPath, rows)
    const nextRows = rows.map((row, idx): unknown => {
      if (!targets.has(idx) || typeof row !== 'object' || row === null || Array.isArray(row)) {
        return row
      }
      return { ...(row as Record<string, unknown>), [columnKey]: value }
    })
    this.#state = { ...this.#state, [rowsPath]: nextRows }
    this.#stateRevision += 1
    this.#markEditedRows(rowsPath, rowIndices)
    this.#dirty = true
    this.#onChange()
  }

  #mergePastedRow(
    prev: unknown,
    safeKeys: readonly string[],
    values: readonly string[],
  ): Record<string, unknown> {
    const nextRow: Record<string, unknown> = isPlainRecord(prev) ? { ...prev } : {}
    for (let cOffset = 0; cOffset < values.length && cOffset < safeKeys.length; cOffset += 1) {
      const key = safeKeys[cOffset]
      if (key !== undefined) {
        nextRow[key] = values[cOffset] ?? ''
      }
    }
    return nextRow
  }

  /** Pastes a multi-row TSV/Excel matrix into an editable grid, auto-appending rows when permitted. */
  pasteTableCells(options: {
    readonly rowsPath: string
    readonly startRow: number
    readonly targetRows?: readonly number[] | undefined
    readonly columnKeys: readonly string[]
    readonly matrix: readonly (readonly string[])[]
    readonly allowAddRow: boolean
    readonly newRowTemplate?: Readonly<Record<string, LiteralValue>> | undefined
  }): number {
    const { rowsPath, startRow, columnKeys, matrix, allowAddRow, newRowTemplate } = options
    const safeKeys = columnKeys.filter(
      (k) => k !== '__proto__' && k !== 'constructor' && k !== 'prototype',
    )
    if (startRow < 0 || safeKeys.length === 0 || matrix.length === 0) {
      return 0
    }
    const existing: unknown = this.#state[rowsPath]
    const baseRows: unknown[] = Array.isArray(existing) ? [...(existing as readonly unknown[])] : []
    this.#ensureTableBaseline(rowsPath, baseRows)
    const touched: number[] = []
    for (let rOffset = 0; rOffset < matrix.length; rOffset += 1) {
      const targetIdx = pasteTargetRow(options.targetRows, startRow, rOffset, baseRows.length)
      if (targetIdx < 0) {
        continue
      }
      if (targetIdx >= baseRows.length) {
        if (!allowAddRow) {
          break
        }
        baseRows.push(newRowTemplate ? { ...newRowTemplate } : {})
      }
      baseRows[targetIdx] = this.#mergePastedRow(
        baseRows[targetIdx],
        safeKeys,
        matrix[rOffset] ?? [],
      )
      touched.push(targetIdx)
    }
    if (touched.length === 0) {
      return 0
    }
    this.#state = { ...this.#state, [rowsPath]: baseRows }
    this.#stateRevision += 1
    this.#markEditedRows(rowsPath, touched)
    this.#dirty = true
    this.#onChange()
    return touched.length
  }

  /** Queries a read-only (`mode: 'query'`) orchestration for searchable type-ahead lookup fields. */
  async runLookupQuery(
    bindingKey: string,
    queryInput: string,
    query: string,
  ): Promise<readonly Readonly<Record<string, unknown>>[]> {
    const spec = this.#spec
    if (this.#disposed || spec === undefined || this.#e1 === undefined) {
      return []
    }
    const binding = spec.orchestrations[bindingKey]
    if (binding === undefined || binding.mode !== 'query') {
      return []
    }
    const inputName = queryInput.trim() || 'Query'
    const resolved = { [inputName]: query }
    const invoked = await invokeQuery(this.#e1, binding, resolved)
    if (invoked.kind === 'thrown') {
      throw invoked.error
    }
    if (!Array.isArray(invoked.extracted)) {
      return []
    }
    return invoked.extracted.filter(
      (entry): entry is Readonly<Record<string, unknown>> =>
        typeof entry === 'object' && entry !== null && !Array.isArray(entry),
    )
  }

  /** Uploads a binary Media Object file (`F00165`) via a declared upload orchestration with size/type guardrails. */
  async uploadBinaryAttachment(options: {
    readonly uploadBinding: string
    readonly refreshBinding: string
    readonly inputs: Readonly<Record<string, BindingExpr>>
    readonly targetStateKey: string
    readonly file: File
    readonly acceptedFileTypes?: readonly string[] | undefined
    readonly maxFileSizeMb?: number | undefined
  }): Promise<void> {
    return uploadSessionBinaryAttachment(this.#host, options)
  }

  /** Sends an operator email summary through a declared EnterpriseOne email orchestration. */
  async sendEmailSummary(
    bindingKey: string,
    inputs: Readonly<Record<string, string>>,
  ): Promise<boolean> {
    return sendSessionEmailSummary(this.#host, bindingKey, inputs)
  }

  /** Validates visible form fields and declarative cross-field rules before running actions. */
  runFormActions(
    fields: readonly FormFieldSpec[],
    actions: readonly StackAction[],
    validations?: readonly FormValidationRule[],
  ): void {
    if (actionsRequireFormValidation(actions)) {
      const ctx = this.context()
      const errors = validateFormFields(fields, ctx)
      const { blockErrors, warnMessages } = validateFormRulesBySeverity(validations, ctx, errors)
      if (Object.keys(errors).length > 0 || blockErrors.length > 0) {
        this.#fieldErrors = errors
        this.#formErrors = blockErrors
        this.#notice = undefined
        this.#onChange()
        return
      }
      if (warnMessages.length > 0) {
        this.#fieldErrors = {}
        this.#formErrors = []
        this.#promptConfirm({
          title: 'Warning — review before continuing',
          message: warnMessages.join(' '),
          actionLabel: 'Continue anyway',
          run: async () => {
            await this.runActions(actions)
            return true
          },
        })
        return
      }
    }
    if (Object.keys(this.#fieldErrors).length > 0 || this.#formErrors.length > 0) {
      this.#fieldErrors = {}
      this.#formErrors = []
      this.#onChange()
    }
    void this.runActions(actions)
  }

  dismissConfirm(): void {
    this.#activeConfirmToken = undefined
    this.#pendingConfirm = undefined
    this.#transitionPhase({ type: 'CANCEL_CONFIRM' })
    this.#onChange()
  }

  #blockIfBulkGridInvalid(
    spec: StackSpec,
    bulk: TableBulkActionSpec,
    rows: readonly Readonly<Record<string, unknown>>[],
  ): boolean {
    const matchingTable = findMatchingEditableTable(
      spec,
      (table) =>
        table.bulkAction?.binding === bulk.binding && table.bulkAction?.label === bulk.label,
    )
    if (matchingTable === undefined) {
      return false
    }
    const gridErrors = collectTableValidationErrors(matchingTable.columns, rows, this.context())
    if (gridErrors.length === 0) {
      return false
    }
    this.#notice = { status: 'failure', ...summarizeGridErrors(gridErrors) }
    this.#onChange()
    return true
  }

  /** Runs a table bulk action across all checked rows sequentially with single confirmation and live progress. */
  runBulkAction(
    bulk: TableBulkActionSpec,
    rows: readonly Readonly<Record<string, unknown>>[],
    onSuccessClear?: () => void,
  ): void {
    runSessionBulkAction(this.#host, bulk, rows, onSuccessClear)
  }

  async runActions(
    actions: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<ActionRunOutcome> {
    const queue: StackAction[] = [...actions]
    while (queue.length > 0) {
      const action = queue.shift()
      if (action === undefined) {
        continue
      }
      if (action.type === 'if') {
        const matched = evaluatePredicate(action.when, this.context(item))
        const branch = matched ? action.onTrue : (action.onFalse ?? [])
        if (branch.length > 0) {
          queue.unshift(...branch)
        }
        continue
      }
      const keepGoing = await this.#runSingle(action, [...queue], item)
      if (!keepGoing) {
        return this.#pendingConfirm !== undefined ? 'suspended' : 'halted'
      }
    }
    return 'completed'
  }

  #triggerOnEnter(spec: StackSpec, cardId: string): void {
    const card = spec.cards.find((candidate) => candidate.id === cardId)
    if (card?.onEnter && card.onEnter.length > 0) {
      this.#lastRefreshedAt = this.#env.now()
      void this.runActions(card.onEnter)
    }
  }

  #setIncompleteRowsNotice(shownRows: number | undefined): void {
    const headline =
      shownRows === undefined
        ? 'Incomplete results'
        : `Incomplete results — showing the first ${shownRows} ${shownRows === 1 ? 'row' : 'rows'}`
    this.#notice = {
      status: 'unknown',
      headline,
      guidance:
        'JD Edwards reported more records but returned no way to load them. Refresh or narrow the query.',
    }
  }

  #applyReply(
    action: CallAction,
    binding: OrchestrationBinding,
    reply: unknown,
    outcome: JdeOutcome,
  ): boolean {
    this.#lastResponse = reply
    const extracted = extractResult(binding, reply)
    const nextHref = extractNextPageHref(reply)
    if (action.targetStateKey !== undefined && outcome.status === 'success') {
      if (binding.mode === 'query') {
        this.#scopedQueryStateKeys.add(action.targetStateKey)
      }
      this.#state = { ...this.#state, [action.targetStateKey]: extracted }
      this.#tableBaselines.delete(action.targetStateKey)
      this.#editedTableRows.delete(action.targetStateKey)
      if (nextHref !== undefined) {
        this.#nextPageLinks.set(action.targetStateKey, {
          bindingKey: action.binding,
          href: nextHref,
        })
      } else {
        this.#nextPageLinks.delete(action.targetStateKey)
      }
    }
    if (binding.mode === 'mutation' || outcome.status !== 'success') {
      this.#notice = {
        status: outcome.status,
        headline: outcomeHeadline(binding, outcome.status),
        guidance: outcome.message,
      }
    } else if (
      action.targetStateKey !== undefined &&
      nextHref === undefined &&
      isTruncatedJdeReply(reply)
    ) {
      this.#setIncompleteRowsNotice(countRenderedRows(extracted))
    }
    return outcome.status === 'success'
  }

  #hydrationBlockingNotice(label: string): ExecutionNotice | undefined {
    if (this.#checkpointHydration === 'error') {
      return {
        status: 'unknown',
        headline: `Saved checkpoint unreadable — ${label} blocked`,
        guidance:
          this.#checkpointReadError ??
          'Durable checkpoint storage could not be read. Resolve storage errors before sending another write.',
      }
    }
    if (this.#checkpointHydration === 'hydrating') {
      return {
        status: 'unknown',
        headline: `Checking saved update checkpoint before running ${label}`,
        guidance:
          'Wait for saved update checkpoint recovery to finish loading before sending a write.',
      }
    }
    if (this.#journalHydration === 'corrupt') {
      return {
        status: 'unknown',
        headline: `Transaction journal corrupt — ${label} blocked`,
        guidance:
          this.#journalCorruptMessage ??
          'Durable transaction journal could not be read. Inspect quarantined storage before sending another write.',
      }
    }
    if (this.#journalHydration === 'hydrating') {
      return {
        status: 'unknown',
        headline: `Checking saved transaction journal before running ${label}`,
        guidance:
          'Wait for saved transaction recovery state to finish loading before sending a write.',
      }
    }
    if (this.#offlineHydration === 'error') {
      return {
        status: 'unknown',
        headline: `Offline outbox unreadable — ${label} blocked`,
        guidance:
          this.#offlineReadError ??
          'Durable offline outbox storage could not be read. Resolve storage errors before sending another write.',
      }
    }
    if (this.#offlineHydration === 'hydrating') {
      return {
        status: 'unknown',
        headline: `Checking offline outbox before running ${label}`,
        guidance:
          'Wait for offline outbox recovery state to finish loading before sending a write.',
      }
    }
    return gate.bulkNotice(this.#bulkRecovery, label)
  }

  #blockIfReconcilePending(label: string): boolean {
    const hydrationNotice = this.#hydrationBlockingNotice(label)
    if (hydrationNotice !== undefined) {
      this.#notice = hydrationNotice
      this.#onChange()
      return true
    }
    if (this.#pendingReconcile !== undefined) {
      const isTagWrite = this.#pendingReconcile.orchestration.startsWith('tag:')
      this.#notice = {
        status: 'unknown',
        headline: `Review unconfirmed ${this.#pendingReconcile.label} before running ${label}`,
        guidance: isTagWrite
          ? 'An earlier PLC tag write was not confirmed by Ignition Gateway. Verify the tag value in Ignition or at the PLC and acknowledge the reconciliation notice before sending another write.'
          : 'An earlier update was not confirmed by JD Edwards. Check EnterpriseOne and acknowledge the reconciliation notice before sending another write.',
      }
      this.#onChange()
      return true
    }
    const unconfirmedTx = this.#journalRuns.find((run) => run.status === 'paused_unconfirmed')
    if (unconfirmedTx !== undefined) {
      this.#notice = {
        status: 'unknown',
        headline: `Review unconfirmed transaction ${unconfirmedTx.label} before running ${label}`,
        guidance:
          'A multi-step transaction has an unconfirmed step in JD Edwards. Resolve it before sending another write.',
      }
      this.#onChange()
      return true
    }
    if (this.#recoveredBulk !== undefined) {
      this.#notice = {
        status: 'unknown',
        headline: `Review stopped batch ${this.#recoveredBulk.label} before running ${label}`,
        guidance:
          'An earlier batch stopped or was interrupted with an unconfirmed row. Review and dismiss the recovered batch notice before sending another write.',
      }
      this.#onChange()
      return true
    }
    return false
  }

  #prepareCallInput(
    action: CallAction,
    binding: OrchestrationBinding,
    item?: Record<string, unknown>,
    confirmToken?: string,
  ) {
    const resolvedInputs = resolveInputs(action.inputs, this.context(item))
    const repeatingRows =
      binding.inputFormat === 'repeating'
        ? resolveRepeatingRows(action, this.#state, (row) => this.context(row))
        : undefined
    const payload = buildOrchestrationPayload(binding, resolvedInputs, repeatingRows)
    const inputsSummary =
      repeatingRows !== undefined
        ? `${summarizeInputs(resolvedInputs)} (${repeatingRows.length} detail ${repeatingRows.length === 1 ? 'row' : 'rows'})`
        : summarizeInputs(resolvedInputs)
    const limits = validateRepeatingPayloadLimits({
      binding,
      payload,
      rowCount: repeatingRows?.length,
      maxRows: action.maxRows,
      maxBytes: action.maxBytes,
    })
    if (!limits.ok) {
      this.#notice = {
        status: 'failure',
        headline: `${binding.label} blocked — payload too large`,
        guidance: limits.reason ?? 'Request payload exceeds JD Edwards size limit.',
      }
      this.#onChange()
      return undefined
    }
    const evalData = { resolvedInputs, repeatingRows, payload, inputsSummary }
    return this.#capturePreparedEnvelope(action.binding, evalData, confirmToken)
  }

  #captureBaselineRows(
    binding: OrchestrationBinding,
  ): readonly Readonly<Record<string, unknown>>[] | undefined {
    const baselinePath = binding.reconcileBinding?.baselineRowsPath?.trim()
    if (!baselinePath) {
      return undefined
    }
    const raw = readPath(this.#state, baselinePath)
    if (!Array.isArray(raw)) {
      return undefined
    }
    return raw.filter(isPlainRecord)
  }

  async #verifyMutationReadback(
    ticket: SessionWorkTicket,
    unit: PreparedDispatchUnit,
    binding: MutationBinding,
    write: InvokeBindingReplied,
  ): Promise<InvokeBindingReplied> {
    const rec = binding.reconcileBinding
    if (
      !rec ||
      !hasScopedReadbackMatch(rec) ||
      !hasNonEmptyScopedInputs(unit.reconcileInputs) ||
      !ticket.isCurrent()
    ) {
      return write
    }
    const query = ticket.spec.orchestrations[rec.bindingKey]
    if (query?.mode !== 'query') {
      return write
    }
    const read = await invokeQuery(ticket.e1, query, unit.reconcileInputs)
    // Even a not-sent read error occurs AFTER the write. Never reject or replay the write.
    if (read.kind === 'thrown' || read.outcome.status !== 'success' || !ticket.isCurrent()) {
      return write
    }
    if (!matchesReadback(unit, rec, query, read)) {
      return write
    }
    const { readbackPending: _pending, ...confirmed } = write
    return {
      ...confirmed,
      outcome: {
        ...write.outcome,
        status: 'success',
        message: 'JD Edwards confirmed the update on readback.',
      },
    }
  }

  async #executeMutationCall(
    e1: EnterpriseOne,
    action: CallAction,
    binding: MutationBinding,
    prepared: {
      readonly resolvedInputs: Readonly<Record<string, unknown>>
      readonly payload: ReturnType<typeof buildOrchestrationPayload>
      readonly inputsSummary: string
    },
    ticket: SessionWorkTicket,
    dispatchedSpecId: string,
    startedAt: number,
    item?: Record<string, unknown>,
  ): Promise<{
    readonly ok: boolean
    readonly outcomeStatus: JdeOutcomeStatus
    readonly stale: boolean
  }> {
    const envelope = ticket.envelope
    const reconcileInputs =
      binding.reconcileBinding?.inputs !== undefined
        ? resolveInputs(binding.reconcileBinding.inputs, this.context(item))
        : undefined
    const intent = compileBindingWriteIntent(binding, prepared.resolvedInputs, {
      preparedPayload: prepared.payload,
    })
    const unit = createPreparedDispatchUnit({
      specId: dispatchedSpecId,
      branchPlant: ticket.branchPlant,
      bindingKey: action.binding,
      orchestration: binding.name,
      label: binding.label,
      inputsSummary: prepared.inputsSummary,
      resolvedInputs: prepared.resolvedInputs,
      mappedPayload: prepared.payload,
      intent,
      baselineRows: this.#captureBaselineRows(binding),
      reconcileInputs,
      executionEnvelope: envelope,
      now: startedAt,
    })
    const result = await dispatchPreparedMutation<InvokeBindingReplied>({
      unit,
      env: this.#env,
      beforeSend: () => ticket.isCurrent(),
      send: (attempt) =>
        this.#withCloseGuard(true, async () => {
          const invoked = await invokeMutation(e1, binding, attempt, {
            effectMode: this.#env.effectMode,
          })
          if (invoked.kind === 'thrown') {
            throw invoked.error
          }
          return invoked.readbackPending
            ? this.#verifyMutationReadback(ticket, unit, binding, invoked)
            : invoked
        }),
      classify: (invoked) => invoked.outcome,
    })

    if (!ticket.isCurrent()) {
      return { ok: false, outcomeStatus: 'unknown', stale: true }
    }
    const apply = (v: InvokeBindingReplied, status: JdeOutcomeStatus) =>
      this.#applyReply(action, binding, v.reply, { ...v.outcome, status, message: result.message })

    if (result.outcome === 'blocked') {
      ticket.commit(() => {
        this.#notice = {
          status: 'failure',
          headline: `${binding.label} blocked before sending`,
          guidance: result.message,
        }
        this.#onChange()
      })
      return { ok: false, outcomeStatus: 'unknown', stale: false }
    }

    if (result.outcome === 'uncertain') {
      ticket.requireReconcile()
      ticket.commit(() => {
        this.#pendingReconcile = result.checkpoint
        this.#reconcileCheck = INITIAL_RECONCILE_CHECK
        this.#recordActivity({
          orchestration: binding.name,
          label: binding.label,
          mode: binding.mode,
          status: 'unknown',
          durationMs: Math.max(0, this.#env.now() - startedAt),
          message: result.message,
          inputsSummary: prepared.inputsSummary,
        })
        if (result.value !== undefined) {
          apply(result.value, 'unknown')
        } else {
          this.#notice = {
            status: 'unknown',
            headline: outcomeHeadline(binding, 'unknown'),
            guidance: result.message,
          }
        }
        this.#onChange()
      })
      return { ok: false, outcomeStatus: 'unknown', stale: false }
    }

    if (result.outcome === 'rejected') {
      ticket.commit(() => {
        this.#recordActivity({
          orchestration: binding.name,
          label: binding.label,
          mode: binding.mode,
          status: 'failure',
          durationMs: Math.max(0, this.#env.now() - startedAt),
          message: result.message,
          inputsSummary: prepared.inputsSummary,
        })
        if (result.value !== undefined) {
          apply(result.value, 'failure')
        } else {
          this.#notice = {
            status: 'failure',
            headline: outcomeHeadline(binding, 'failure'),
            guidance: result.message,
          }
        }
        this.#onChange()
      })
      return { ok: false, outcomeStatus: 'failure', stale: false }
    }

    const ok =
      ticket.commit(() => {
        this.#recordActivity({
          orchestration: binding.name,
          label: binding.label,
          mode: binding.mode,
          status: 'success',
          durationMs: Math.max(0, this.#env.now() - startedAt),
          message: result.message,
          inputsSummary: prepared.inputsSummary,
        })
        const applied = apply(result.value, 'success')
        this.#onChange()
        return applied
      }) === true
    return { ok, outcomeStatus: 'success', stale: false }
  }

  #maybeCacheQueryCallSnapshot(
    e1: EnterpriseOne,
    action: CallAction,
    binding: OrchestrationBinding,
    resolvedInputs: Readonly<Record<string, unknown>>,
    reply: unknown,
  ): void {
    const targetKey = action.targetStateKey?.trim()
    if (binding.cacheOffline === undefined || !targetKey || this.#spec === undefined) {
      return
    }
    this.#recordLiveSnapshotRead({
      spec: this.#spec,
      e1,
      bindingKey: action.binding,
      binding,
      targetStateKey: targetKey,
      resolvedInputs,
      reply,
      extracted: extractResult(binding, reply),
      cacheSpec: binding.cacheOffline,
    })
  }

  async #maybeRestoreQueryCallSnapshot(
    e1: EnterpriseOne,
    action: CallAction,
    binding: OrchestrationBinding,
    resolvedInputs: Readonly<Record<string, unknown>>,
  ): Promise<boolean> {
    const targetKey = action.targetStateKey?.trim()
    if (binding.cacheOffline === undefined || !targetKey || this.#spec === undefined) {
      return false
    }
    return this.#tryFallbackOfflineSnapshot({
      spec: this.#spec,
      e1,
      bindingKey: action.binding,
      binding,
      targetStateKey: targetKey,
      resolvedInputs,
      cacheSpec: binding.cacheOffline,
    })
  }

  async #executeQueryCall(
    e1: EnterpriseOne,
    action: CallAction,
    binding: QueryBinding,
    prepared: {
      readonly resolvedInputs: Readonly<Record<string, unknown>>
      readonly payload: ReturnType<typeof buildOrchestrationPayload>
      readonly inputsSummary: string
    },
    ticket: SessionWorkTicket,
    startedAt: number,
  ): Promise<{
    readonly ok: boolean
    readonly outcomeStatus: JdeOutcomeStatus
    readonly stale: boolean
  }> {
    const invoked = await this.#withCloseGuard(false, () =>
      invokeQuery(e1, binding, prepared.resolvedInputs, { preparedPayload: prepared.payload }),
    )
    if (!ticket.isCurrent()) {
      return { ok: false, outcomeStatus: 'unknown', stale: true }
    }
    if (invoked.kind === 'thrown') {
      const restored = await this.#maybeRestoreQueryCallSnapshot(
        e1,
        action,
        binding,
        prepared.resolvedInputs,
      )
      if (!ticket.isCurrent()) {
        return { ok: false, outcomeStatus: 'unknown', stale: true }
      }
      if (restored) {
        ticket.commit(() => {
          this.#onChange()
        })
        return { ok: true, outcomeStatus: 'success', stale: false }
      }
      const { status, message: guidance } = invoked.thrown
      const meta = extractThrownNoticeMeta(invoked.error)
      ticket.commit(() => {
        this.#recordActivity({
          orchestration: binding.name,
          label: binding.label,
          mode: binding.mode,
          status,
          durationMs: Math.max(0, this.#env.now() - startedAt),
          message: guidance,
          inputsSummary: prepared.inputsSummary,
        })
        this.#notice = {
          status,
          headline: outcomeHeadline(binding, status),
          guidance,
          ...(meta.technicalDetail !== undefined ? { technicalDetail: meta.technicalDetail } : {}),
          ...(meta.actionHint !== undefined ? { actionHint: meta.actionHint } : {}),
        }
        this.#onChange()
      })
      return { ok: false, outcomeStatus: status, stale: false }
    }
    const ok =
      ticket.commit(() => {
        this.#recordActivity({
          orchestration: binding.name,
          label: binding.label,
          mode: binding.mode,
          status: invoked.outcome.status,
          durationMs: Math.max(0, this.#env.now() - startedAt),
          message: invoked.outcome.message,
          inputsSummary: prepared.inputsSummary,
        })
        const applied = this.#applyReply(action, binding, invoked.reply, invoked.outcome)
        if (applied) {
          this.#maybeCacheQueryCallSnapshot(
            e1,
            action,
            binding,
            prepared.resolvedInputs,
            invoked.reply,
          )
        }
        this.#onChange()
        return applied
      }) === true
    return { ok, outcomeStatus: invoked.outcome.status, stale: false }
  }

  #canExecuteCall(action: CallAction, binding: OrchestrationBinding): boolean {
    if (this.#e1 === undefined) {
      return false
    }
    if (binding.mode !== 'mutation') {
      const entitlementDenied = this.#entitlementDeniedReason()
      if (entitlementDenied !== undefined) {
        this.#notice = {
          status: 'failure',
          headline: `${binding.label} blocked`,
          guidance: entitlementDenied,
        }
        this.#onChange()
        return false
      }
      return true
    }
    const tagFaults =
      this.#spec !== undefined
        ? findBadQualityTagsForCall(this.#spec, action, this.#tagSnapshot())
        : []
    return this.#preflightMutationGate({
      label: binding.label,
      orchestration: binding.name,
      mode: binding.mode,
      tagFaults,
    })
  }

  async #afterCallCompleted(
    ok: boolean,
    binding: OrchestrationBinding,
    action: CallAction,
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    if (!ok) {
      return false
    }
    if (binding.mode === 'mutation') {
      this.invalidateResources()
    }
    return action.onSuccess ? (await this.runActions(action.onSuccess, item)) === 'completed' : true
  }

  async #afterCallFinished(
    ok: boolean,
    outcomeStatus: JdeOutcomeStatus,
    binding: OrchestrationBinding,
    action: CallAction,
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    if (ok) {
      return this.#afterCallCompleted(ok, binding, action, item)
    }
    if (outcomeStatus === 'failure' && action.onFailure && action.onFailure.length > 0) {
      await this.runActions(action.onFailure, item)
    }
    return false
  }

  async #executeCall(
    action: CallAction,
    binding: OrchestrationBinding,
    item?: Record<string, unknown>,
    preparedArg?: gate.PreparedActionEnvelope<{
      readonly resolvedInputs: Readonly<Record<string, unknown>>
      readonly payload: ReturnType<typeof buildOrchestrationPayload>
      readonly inputsSummary: string
    }>,
  ): Promise<boolean> {
    const env = preparedArg ?? this.#prepareCallInput(action, binding, item)
    if (env === undefined) {
      return false
    }
    if (binding.mode === 'mutation') {
      await this.#awaitRecoveryBarrier()
    }
    if (!this.#isPreparedFresh(env) || !this.#canExecuteCall(action, binding) || !this.#e1) {
      return false
    }
    const prepared = env.evaluatedPayload
    const startedAt = this.#env.now()
    const outcome = await this.#runWork(
      'work',
      async (ticket) => {
        const e1 = ticket.e1
        if (e1 === undefined) {
          return { ok: false, outcomeStatus: 'unknown' as JdeOutcomeStatus, stale: true }
        }
        const dispatchedSpecId = ticket.scopeId
        ticket.commit(() => {
          this.#notice = undefined
          this.#onChange()
        })
        switch (binding.mode) {
          case 'mutation': {
            if (dispatchedSpecId === '') {
              ticket.commit(() => {
                this.#notice = {
                  status: 'failure',
                  headline: `${binding.label} blocked before sending`,
                  guidance: 'Active Stack scope is required before sending a JD Edwards mutation.',
                }
                this.#onChange()
              })
              return { ok: false, outcomeStatus: 'unknown' as JdeOutcomeStatus, stale: false }
            }
            return this.#executeMutationCall(
              e1,
              action,
              binding,
              prepared,
              ticket,
              dispatchedSpecId,
              startedAt,
              item,
            )
          }
          case 'query':
            return this.#executeQueryCall(e1, action, binding, prepared, ticket, startedAt)
          default:
            return assertNever(binding)
        }
      },
      {
        onRejected: () => ({
          ok: false,
          outcomeStatus: 'unknown' as JdeOutcomeStatus,
          stale: true,
        }),
      },
    )
    if (outcome === undefined || outcome.stale) {
      return false
    }
    return this.#afterCallFinished(outcome.ok, outcome.outcomeStatus, binding, action, item)
  }

  #collectConfirmationFacts(
    resolvedInputs: Readonly<Record<string, unknown>>,
  ): readonly PendingConfirmationFact[] {
    const facts: PendingConfirmationFact[] = []
    for (const [key, value] of Object.entries(resolvedInputs)) {
      if (facts.length >= 6) {
        break
      }
      if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed !== '') {
          facts.push({ key, value: trimmed })
        }
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        facts.push({ key, value: String(value) })
      }
    }
    return facts
  }

  #requestConfirmation(
    action: CallAction,
    binding: OrchestrationBinding,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): void {
    const prepared = this.#prepareCallInput(action, binding, item, gate.createConfirmToken())
    if (prepared === undefined) {
      return
    }
    this.#promptConfirm({
      title: binding.confirmTitle ?? `Confirm ${binding.label}?`,
      message:
        binding.confirmMessage ??
        `Run ${binding.name} in JD Edwards EnterpriseOne as ${this.#e1?.user.userId ?? ''}?`,
      actionLabel: binding.confirmActionLabel ?? binding.label,
      bindingKey: action.binding,
      touches: binding.touches,
      facts: this.#collectConfirmationFacts(prepared.evaluatedPayload.resolvedInputs),
      confirmToken: prepared.confirmToken,
      run: () => this.#executeCall(action, binding, item, prepared),
      remaining,
      item,
    })
  }

  #ensureScriptSupported(script: StackScript, inputsSummary: string): boolean {
    const support = this.#env.checkScriptSupport
      ? this.#env.checkScriptSupport()
      : checkScriptRuntimeSupport()
    if (support.supported) {
      return true
    }
    const guidance =
      support.reason ?? 'This browser does not meet the requirements to run confined Stack scripts.'
    this.#recordActivity({
      orchestration: `script:${script.label}`,
      label: script.label,
      mode: 'script',
      status: 'failure',
      durationMs: 0,
      message: guidance,
      inputsSummary,
    })
    this.#notice = {
      status: 'failure',
      headline: `${script.label} unavailable in this browser`,
      guidance,
    }
    this.#onChange()
    return false
  }

  async #invokeConfinedScript(
    script: StackScript,
    specRef: StackSpec,
    e1Ref: EnterpriseOne,
    ticket: SessionWorkTicket,
    scope: EffectScope | undefined,
    item?: Record<string, unknown>,
    signal?: { readonly aborted: boolean; readonly reason?: unknown },
  ): Promise<{ readonly status: JdeOutcomeStatus; readonly message: string }> {
    const { runStackScript } = await import('./script-runner.ts')
    if (signal?.aborted === true) {
      throw new JdeConfigurationError(
        signal.reason instanceof Error
          ? signal.reason.message
          : 'Active lock lease aborted before running script.',
      )
    }
    if (!ticket.isCurrent()) {
      throw new JdeConfigurationError('Session changed before running script.')
    }
    return runStackScript({
      spec: specRef,
      script,
      enterpriseOne: e1Ref,
      env: this.#env,
      scopeId: scope?.stackId,
      branchPlant: scope?.branchPlant,
      executionEnvelope: ticket.envelope,
      item,
      beforeSend: () => ticket.isCurrent() && signal?.aborted !== true,
      getState: (path) => (path === undefined ? this.#state : readPath(this.#state, path)),
      setState: (key, value) => {
        ticket.commit(() => {
          this.#state = { ...this.#state, [key]: value }
        })
      },
      navigate: (cardId) => {
        ticket.commit(() => {
          if (this.#spec !== undefined) {
            this.#currentCardId = cardId
            this.#triggerOnEnter(this.#spec, cardId)
          }
        })
      },
      openE1App: e1Ref.openApp,
    })
  }

  async #executeScript(script: StackScript, item?: Record<string, unknown>): Promise<boolean> {
    const inputsSummary = item ? '(selected row)' : '(card state)'
    if (this.#spec === undefined || this.#e1 === undefined) {
      return false
    }
    if (!this.#ensureScriptSupported(script, inputsSummary)) {
      return false
    }
    if (script.mutates === true) {
      const res = await dispatchGuardedJdeWrite(this.#host, {
        bindingKey: script.label,
        orchestration: `script:${script.label}`,
        label: script.label,
        mode: 'script',
        inputsSummary,
        failureHeadline: `${script.label} failed`,
        invoke: (_attempt, ticket, signal) =>
          this.#invokeConfinedScript(
            script,
            ticket.spec,
            ticket.e1,
            ticket,
            ticket.effectScope,
            item,
            signal,
          ),
        classifyResult: (result) => result,
        formatSuccessNotice: (_result, message) => ({
          headline: `${script.label} succeeded`,
          guidance: message,
        }),
      })
      return res.ok
    }
    const startedAt = this.#env.now()
    const specRef = this.#spec
    const e1Ref = this.#e1
    const dispatchedScope = this.#effectScope()
    const ok = await this.#runWork<boolean>(
      'work',
      async (ticket) => {
        ticket.commit(() => {
          this.#notice = undefined
          this.#onChange()
        })
        const result = await this.#invokeConfinedScript(
          script,
          specRef,
          e1Ref,
          ticket,
          dispatchedScope,
          item,
        )
        if (!ticket.isCurrent()) {
          return false
        }
        if (result.status === 'unknown') {
          ticket.requireReconcile()
        }
        ticket.commit(() => {
          this.#recordActivity({
            orchestration: `script:${script.label}`,
            label: script.label,
            mode: 'script',
            status: result.status,
            durationMs: Math.max(0, this.#env.now() - startedAt),
            message: result.message,
            inputsSummary,
          })
          this.#notice = {
            status: result.status,
            headline: outcomeHeadline(
              { label: script.label } as OrchestrationBinding,
              result.status,
            ),
            guidance: result.message,
          }
          this.#onChange()
        })
        return result.status === 'success'
      },
      { onRejected: () => false },
    )
    return ok === true
  }

  #requestScriptConfirmation(
    script: StackScript,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): void {
    this.#promptConfirm({
      title: script.confirmTitle ?? `Run ${script.label}?`,
      message:
        script.confirmMessage ??
        `Run script "${script.label}" in EnterpriseOne as ${this.#e1?.user.userId ?? ''}?`,
      actionLabel: script.confirmActionLabel ?? script.label,
      run: () => this.#executeScript(script, item),
      remaining,
      item,
    })
  }

  async #runCallAction(
    spec: StackSpec,
    action: CallAction,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const binding = spec.orchestrations[action.binding]
    if (binding === undefined) {
      return false
    }
    if (binding.inputFormat === 'repeating' && action.repeatingRowsPath?.trim()) {
      const rowsPath = action.repeatingRowsPath.trim()
      const matchingTable = findMatchingEditableTable(spec, (table) => table.rowsPath === rowsPath)
      const rawRows = readPath(this.#state, rowsPath)
      if (matchingTable !== undefined && Array.isArray(rawRows)) {
        const records = rawRows.filter(isPlainRecord)
        const gridErrors = collectTableValidationErrors(
          matchingTable.columns,
          records,
          this.context(),
        )
        if (gridErrors.length > 0) {
          this.#notice = { status: 'failure', ...summarizeGridErrors(gridErrors) }
          this.#onChange()
          return false
        }
      }
    }
    if (needsConfirmation(action, binding)) {
      this.#requestConfirmation(action, binding, remaining, item)
      return false
    }
    return this.#executeCall(action, binding, item)
  }

  async #runScriptAction(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'runScript' }>,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const script = spec.scripts?.[action.scriptId]
    if (script === undefined) {
      return false
    }
    const confirms =
      script.mutates === true && (action.confirm === true || script.confirmMessage !== undefined)
    if (confirms) {
      this.#requestScriptConfirmation(script, remaining, item)
      return false
    }
    return this.#executeScript(script, item)
  }

  #buildAppLaunchRequest(
    action: OpenAppAction,
    params: Readonly<Record<string, string>>,
  ): E1AppLaunchRequest {
    return {
      appId: action.appId,
      formId: action.formId,
      ...(action.version ? { version: action.version } : {}),
      ...(Object.keys(params).length > 0 ? { params } : {}),
      ...(action.mode === undefined ? {} : { mode: action.mode }),
      ...(action.queryId ? { queryId: action.queryId } : {}),
      ...(action.personalFormId ? { personalFormId: action.personalFormId } : {}),
      ...(action.adhocQueryJSON === undefined ? {} : { adhocQueryJSON: action.adhocQueryJSON }),
      ...(action.watchlistId ? { watchlistId: action.watchlistId } : {}),
    }
  }

  #finishShellLaunch(
    launched: boolean,
    ok: readonly [string, string],
    fallback: readonly [string, string],
  ): boolean {
    const [headline, guidance] = launched ? ok : fallback
    this.#notice = { status: launched ? 'success' : 'unknown', headline, guidance }
    this.#onChange()
    return launched
  }

  #blockShellHostIfRestricted(label: string, hasHost: boolean): boolean {
    const effectMode = requireStackEffectMode(this.#env)
    if (!hasHost || !isWriteBlockedEffectMode(effectMode)) {
      return false
    }
    const guidance = formatWriteBlockedMessage(effectMode, label, this.#env.durabilityPolicyMessage)
    this.#recordActivity({
      orchestration: `shell:${label}`,
      label,
      mode: 'app',
      status: 'failure',
      durationMs: 0,
      message: guidance,
      inputsSummary: `(blocked: ${effectMode} mode)`,
    })
    this.#notice = {
      status: 'failure',
      headline: effectMode === 'preview' ? `${label} — Blocked (simulated)` : `${label} blocked`,
      guidance,
    }
    this.#onChange()
    return true
  }

  #runOpenE1Ube(action: Extract<StackAction, { type: 'openE1Ube' }>): boolean {
    const { ubeId, version, launchAction, promptPO, syncRecent } = action
    const problem = validateE1UbeLaunch({ ubeId, version })
    if (problem !== undefined) {
      return this.#failNotice(`Cannot run ${ubeId}`, problem)
    }
    const target = [ubeId, version].filter(Boolean).join(' / ')
    const runUbe = this.#e1?.runUbe
    if (this.#blockShellHostIfRestricted(`openE1Ube (${ubeId})`, runUbe !== undefined)) {
      return false
    }
    const launched = runUbe?.({ ubeId, version, launchAction, promptPO }) === true
    if (launched && syncRecent === true) {
      this.#e1?.syncRecentReports?.(true)
    }
    return this.#finishShellLaunch(
      launched,
      [`Requested ${ubeId}`, `Requested ${target} in EnterpriseOne.`],
      runUbe === undefined
        ? [
            `EnterpriseOne UBE preview (${ubeId})`,
            `${target} requires the EnterpriseOne JAS host (runE1UBE) to launch.`,
          ]
        : [
            `Could not confirm launch of ${ubeId}`,
            `EnterpriseOne did not confirm launching ${target}. Check Submitted Jobs (WSJ) before launching again.`,
          ],
    )
  }

  #runOpenFastPath(action: Extract<StackAction, { type: 'openFastPath' }>): boolean {
    const problem = validateFastPathCommand(action.command)
    if (problem !== undefined) {
      return this.#failNotice('Invalid Fast Path', problem)
    }
    const openFastPath = this.#e1?.openFastPath
    if (
      this.#blockShellHostIfRestricted(
        `openFastPath (${action.command})`,
        openFastPath !== undefined,
      )
    ) {
      return false
    }
    return this.#finishShellLaunch(
      openFastPath?.(action.command) === true,
      [`Opened ${action.command}`, `Sent Fast Path ${action.command} to EnterpriseOne.`],
      [
        `Fast Path preview (${action.command})`,
        'Fast Path navigation requires the EnterpriseOne JAS host (doFastPath).',
      ],
    )
  }

  /** Closes the active UBE PDF preview modal/sheet. */
  dismissPdfPreview(): void {
    if (this.#activePdfPreview === undefined) {
      return
    }
    this.#activePdfPreview = undefined
    this.#onChange()
  }

  #recordUbeOutcome(key: string, jobState: ube.UbeTrackedJobState, notice?: ExecutionNotice): void {
    this.#state = { ...this.#state, [key]: jobState }
    if (notice !== undefined) {
      this.#notice = notice
    }
    this.#onChange()
  }

  async #completeUbeJob(
    action: Extract<StackAction, { type: 'runUbe' }>,
    label: string,
    targetKey: string,
    submitted: UbeSubmitResult,
    latest: UbeJobStatusResult | undefined,
    epochTicket: SessionEpochTicket,
  ): Promise<boolean> {
    const executionServer = latest?.executionServer || submitted.executionServer
    const server = executionServer || 'EnterpriseOne'
    const job = submitted.jobNumber
    const completed = ube.buildUbeTrackedJobState(submitted, 'completed', latest)
    const guidance = `Job ${job} completed on ${server}.`
    if (action.downloadPdf !== true) {
      this.#recordUbeOutcome(targetKey, completed, {
        status: 'success',
        headline: `Completed ${label}`,
        guidance,
      })
      return true
    }
    this.#recordUbeOutcome(targetKey, completed)
    const pdf = await ube.downloadSessionUbePdf(this.#host, {
      jobNumber: job,
      executionServer,
      reportName: action.reportName,
      reportVersion: action.reportVersion,
    })
    if (!epochTicket.isCurrent()) {
      return false
    }
    if (pdf.ok) {
      this.#activePdfPreview = {
        fileName: pdf.fileName,
        dataUri: pdf.dataUri,
        jobNumber: job,
        reportName: action.reportName,
      }
      const next = { ...completed, pdfFileName: pdf.fileName }
      this.#recordUbeOutcome(targetKey, next, {
        status: 'success',
        headline: `PDF ready: ${pdf.fileName}`,
        guidance,
      })
    } else {
      const next = { ...completed, status: 'pdf-unavailable' as const, pdfError: pdf.error }
      const unavailable = `Job ${job} completed on ${server}, but its PDF could not be downloaded. Check Submitted Jobs (WSJ) to retrieve the output.`
      const notice: ExecutionNotice = {
        status: 'unknown',
        headline: `Completed ${label} — PDF unavailable`,
        guidance: unavailable,
        technicalDetail: pdf.error,
      }
      this.#recordUbeOutcome(targetKey, next, notice)
    }
    return true
  }

  async #runUbeAction(
    action: Extract<StackAction, { type: 'runUbe' }>,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    if (action.confirm === true) {
      const label = action.label?.trim() || `${action.reportName} (${action.reportVersion})`
      this.#promptConfirm({
        title: `Submit ${label}?`,
        message: `Submit batch report ${action.reportName} (${action.reportVersion}) in JD Edwards EnterpriseOne?`,
        actionLabel: 'Submit report',
        destination: `UBE ${action.reportName} (${action.reportVersion})`,
        facts: [
          { key: 'Report', value: action.reportName },
          { key: 'Version', value: action.reportVersion },
        ],
        run: () => this.#executeUbeAction(action),
        remaining,
        item,
      })
      return false
    }
    return this.#executeUbeAction(action)
  }

  async #executeUbeAction(action: Extract<StackAction, { type: 'runUbe' }>): Promise<boolean> {
    const label = action.label?.trim() || `${action.reportName} (${action.reportVersion})`
    const targetKey = action.targetStateKey?.trim() || '__lastUbeReport'
    const active = this.#activeUbeRun
    if (active?.isCurrent() === true) {
      const jobNumber = this.#unfinishedUbeJobs.get(active.jobKey)?.jobNumber
      this.#notice = ube.ubeRunInProgressNotice(label, active, jobNumber)
      this.#onChange()
      return false
    }
    const epochTicket = this.#captureEpochTicket()
    const run: ube.ActiveUbeRun = {
      jobKey: ube.ubeJobKey(this.#buildActiveEnvelope(), action, targetKey),
      reportName: action.reportName,
      isCurrent: () => epochTicket.isCurrent(),
    }
    this.#activeUbeRun = run
    try {
      return await this.#trackUbeJob(action, label, targetKey, run.jobKey, epochTicket)
    } finally {
      if (this.#activeUbeRun === run) {
        this.#activeUbeRun = undefined
        epochTicket.commit(() => this.#onChange())
      }
    }
  }

  /** Returns the job this action already has unfinished in JDE, or submits a new one. */
  async #submitOrResumeUbeJob(
    action: Extract<StackAction, { type: 'runUbe' }>,
    label: string,
    jobKey: string,
    epochTicket: SessionEpochTicket,
  ): Promise<UbeSubmitResult | undefined> {
    const unfinished = this.#unfinishedUbeJobs.get(jobKey)
    if (unfinished !== undefined) {
      return unfinished
    }
    try {
      const submitted = await this.runUbeReport({
        reportName: action.reportName,
        reportVersion: action.reportVersion,
      })
      if (submitted !== undefined && submitted.jobNumber !== '') {
        this.#unfinishedUbeJobs.set(jobKey, submitted)
      }
      return submitted
    } catch (caught: unknown) {
      if (epochTicket.isCurrent()) {
        this.#notice = {
          status: 'failure',
          headline: `Could not submit ${label}`,
          guidance: ube.formatUbeStageError(caught),
        }
        this.#onChange()
      }
      return undefined
    }
  }

  async #trackUbeJob(
    action: Extract<StackAction, { type: 'runUbe' }>,
    label: string,
    targetKey: string,
    jobKey: string,
    epochTicket: SessionEpochTicket,
  ): Promise<boolean> {
    const submitted = await this.#submitOrResumeUbeJob(action, label, jobKey, epochTicket)
    if (submitted === undefined || !epochTicket.isCurrent()) {
      return false
    }
    this.#recordUbeOutcome(targetKey, ube.buildUbeTrackedJobState(submitted, 'submitted'))
    const poll = await ube.pollSessionUbeJob(this.#host, submitted.jobNumber, {
      isCurrent: () => epochTicket.isCurrent(),
      onPoll: (polled) => {
        const active = polled.status === 'waiting' || polled.status === 'processing'
        if (epochTicket.isCurrent() && active) {
          this.#recordUbeOutcome(
            targetKey,
            ube.buildUbeTrackedJobState(submitted, 'running', polled),
          )
        }
      },
    })
    if (!epochTicket.isCurrent() || poll.kind === 'aborted') {
      return false
    }
    if (poll.kind === 'completed') {
      const settled = await this.#completeUbeJob(
        action,
        label,
        targetKey,
        submitted,
        poll.latest,
        epochTicket,
      )
      if (settled) {
        this.#unfinishedUbeJobs.delete(jobKey)
      }
      return settled
    }
    if (poll.kind === 'failed') {
      this.#unfinishedUbeJobs.delete(jobKey)
    }
    const resolved = ube.resolveUbePollNotice(label, submitted, poll)
    this.#recordUbeOutcome(targetKey, resolved.jobState, resolved.notice)
    return resolved.ok
  }

  #runOpenMessageCenter(): boolean {
    const openMessageCenter = this.#e1?.openMessageCenter
    if (this.#blockShellHostIfRestricted('openMessageCenter', openMessageCenter !== undefined)) {
      return false
    }
    return this.#finishShellLaunch(
      openMessageCenter?.() === true,
      ['Opened Work Center', 'Opened the EnterpriseOne Work Center.'],
      [
        'Work Center preview',
        'Opening Work Center requires the EnterpriseOne JAS host (openMessageCenter).',
      ],
    )
  }

  #jasCollaborateNotices(email: boolean, subject: string) {
    if (email) {
      return {
        blank: 'Cannot open EnterpriseOne email',
        ok: ['Opened EnterpriseOne email', `Prepared Collaborate email "${subject}".`] as const,
        refused: [
          'Could not open EnterpriseOne email',
          `EnterpriseOne did not open Collaborate email "${subject}". Check EnterpriseOne and try again.`,
        ] as const,
        preview: [
          'Email action preview',
          'Sending shell-native emails requires the EnterpriseOne JAS host (sendEmailRequest).',
        ] as const,
      }
    }
    return {
      blank: 'Cannot request meeting invite',
      ok: [
        'Requested meeting invite (.ics)',
        `Requested EnterpriseOne iCalendar invite for "${subject}".`,
      ] as const,
      refused: [
        'Could not request meeting invite (.ics)',
        `EnterpriseOne did not open the iCalendar invite for "${subject}". Check EnterpriseOne and try again.`,
      ] as const,
      preview: [
        'Meeting invite preview',
        'Requesting shell-native meeting invites requires the EnterpriseOne JAS host (sendMeetingInviteRequest).',
      ] as const,
    }
  }

  #dispatchJasCollaborate(
    action: Extract<StackAction, { type: 'sendE1Email' | 'sendE1MeetingInvite' }>,
    base: {
      readonly formTitle: string
      readonly parameterizedURL: string
      readonly recipients?: string
      readonly showParameterizedURL: boolean | undefined
    },
  ): { readonly hasHost: boolean; readonly launched: boolean } {
    if (action.type === 'sendE1Email') {
      const fn = this.#e1?.sendE1Email
      return {
        hasHost: fn !== undefined,
        launched: fn?.({ ...base, mailtoInNewWindow: action.mailtoInNewWindow }) === true,
      }
    }
    const fn = this.#e1?.sendE1MeetingInvite
    return {
      hasHost: fn !== undefined,
      launched: fn?.({ ...base, useThunderbird: action.useThunderbird }) === true,
    }
  }

  #runJasCollaborate(
    action: Extract<StackAction, { type: 'sendE1Email' | 'sendE1MeetingInvite' }>,
    item?: Record<string, unknown>,
  ): boolean {
    const ctx = this.context(item)
    const formTitle = evaluateText(action.formTitle, ctx).trim()
    const parameterizedURL = evaluateText(action.parameterizedURL, ctx).trim()
    const copy = this.#jasCollaborateNotices(
      action.type === 'sendE1Email',
      formTitle || parameterizedURL,
    )
    if (formTitle === '' && parameterizedURL === '') {
      return this.#failNotice(
        copy.blank,
        'Provide a form title or parameterized URL before sending.',
      )
    }
    const recipients =
      action.recipients !== undefined ? evaluateText(action.recipients, ctx).trim() : ''
    const base = {
      formTitle,
      parameterizedURL,
      ...(recipients ? { recipients } : {}),
      showParameterizedURL: action.showParameterizedURL,
    }
    const hostFn =
      action.type === 'sendE1Email' ? this.#e1?.sendE1Email : this.#e1?.sendE1MeetingInvite
    if (this.#blockShellHostIfRestricted(action.type, hostFn !== undefined)) {
      return false
    }
    const { hasHost, launched } = this.#dispatchJasCollaborate(action, base)
    return this.#finishShellLaunch(launched, copy.ok, hasHost ? copy.refused : copy.preview)
  }

  #runOpenE1App(action: OpenAppAction, item?: Record<string, unknown>): boolean {
    const ctx = this.context(item)
    const params: Record<string, string> = {}
    for (const [key, expr] of Object.entries(action.params ?? {})) {
      params[key] = evaluateText(expr, ctx)
    }
    const request = this.#buildAppLaunchRequest(action, params)
    const problem = validateE1AppLaunch(request)
    if (problem !== undefined) {
      return this.#failNotice(`Cannot open ${action.appId}`, problem)
    }
    const target = [request.appId, request.formId, request.version].filter(Boolean).join(' / ')
    const openApp = this.#e1?.openApp
    if (this.#blockShellHostIfRestricted(`openE1App (${request.appId})`, openApp !== undefined)) {
      return false
    }
    const launched = openApp?.(request) === true
    this.#recordActivity({
      orchestration: `e1app:${target}`,
      label: `Open ${request.appId}`,
      mode: 'app',
      status: launched ? 'success' : 'unknown',
      durationMs: 0,
      message: launched
        ? `Opened ${target} in EnterpriseOne.`
        : `Preview mode: ${target} opens automatically when embedded inside EnterpriseOne.`,
      inputsSummary: summarizeInputs(params),
    })
    return this.#finishShellLaunch(
      launched,
      [`Opened ${request.appId}`, `Launched ${target} in EnterpriseOne.`],
      [
        `EnterpriseOne app preview (${request.appId})`,
        `${target} requires the EnterpriseOne JAS host (runE1App) to open.`,
      ],
    )
  }

  #runNavigate(spec: StackSpec, action: Extract<StackAction, { type: 'navigate' }>): boolean {
    const guardCheck = this.canNavigateTo(action.cardId)
    if (!guardCheck.allowed) {
      const currentCard = spec.cards.find((candidate) => candidate.id === this.#currentCardId)
      const targetCard = spec.cards.find((candidate) => candidate.id === action.cardId)
      const validated = validateCardFormsForGuard(
        currentCard,
        targetCard?.guard?.allow,
        this.context(),
      )
      this.#fieldErrors = validated.fieldErrors
      this.#formErrors = validated.formErrors
      this.#notice = {
        status: 'unknown',
        headline: 'Complete required step first',
        guidance: guardCheck.reason ?? 'Required step is not complete.',
      }
      this.#onChange()
      return false
    }
    if (action.presentation === 'drawer') {
      this.#drawerCardId = action.cardId
      this.#cancelPendingScans()
      this.#fieldErrors = {}
      this.#formErrors = []
      this.#onChange()
      this.#triggerOnEnter(spec, action.cardId)
      this.#hydrateCardServices(spec, action.cardId)
      this.#evaluateReactiveResources()
      return true
    }
    this.#currentCardId = action.cardId
    this.#drawerCardId = undefined
    this.#stateRevision += 1
    this.#cancelPendingScans()
    this.#fieldErrors = {}
    this.#formErrors = []
    this.#notice = undefined
    this.#onChange()
    this.#triggerOnEnter(spec, action.cardId)
    this.#hydrateCardServices(spec, action.cardId)
    this.#evaluateReactiveResources()
    return true
  }

  #isShellHostAction(action: StackAction): action is Extract<
    StackAction,
    {
      type:
        | 'openE1App'
        | 'openE1Ube'
        | 'openFastPath'
        | 'openMessageCenter'
        | 'sendE1Email'
        | 'sendE1MeetingInvite'
    }
  > {
    return (
      action.type === 'openE1App' ||
      action.type === 'openE1Ube' ||
      action.type === 'openFastPath' ||
      action.type === 'openMessageCenter' ||
      action.type === 'sendE1Email' ||
      action.type === 'sendE1MeetingInvite'
    )
  }

  #runShellHostAction(
    action: Extract<
      StackAction,
      {
        type:
          | 'openE1App'
          | 'openE1Ube'
          | 'openFastPath'
          | 'openMessageCenter'
          | 'sendE1Email'
          | 'sendE1MeetingInvite'
      }
    >,
    item?: Record<string, unknown>,
  ): boolean {
    switch (action.type) {
      case 'openE1App':
        return this.#runOpenE1App(action, item)
      case 'openE1Ube':
        return this.#runOpenE1Ube(action)
      case 'openFastPath':
        return this.#runOpenFastPath(action)
      case 'openMessageCenter':
        return this.#runOpenMessageCenter()
      case 'sendE1Email':
      case 'sendE1MeetingInvite':
        return this.#runJasCollaborate(action, item)
      default:
        return assertNever(action)
    }
  }

  #prepareWriteTag(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'writeTag' }>,
    item?: Record<string, unknown>,
    token?: string,
  ) {
    const k = action.tag
    const value = evaluateExpr(action.value, this.context(item))
    const tagPath = spec.tags?.[k]?.defaultPath?.trim() || k
    const data = { tagKey: k, tagPath, value, inputsSummary: `${k}=${formatDisplayValue(value)}` }
    return this.#capturePreparedEnvelope(`tag:${k}`, data, token)
  }

  async #executeWriteTag(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'writeTag' }>,
    item?: Record<string, unknown>,
    preparedArg?: gate.PreparedActionEnvelope<
      Record<'tagKey' | 'tagPath' | 'inputsSummary', string> & { readonly value: unknown }
    >,
  ): Promise<boolean> {
    const tagSpec = spec.tags?.[action.tag]
    const label = tagSpec?.label ?? action.tag
    const prepared = preparedArg ?? this.#prepareWriteTag(spec, action, item)
    if (prepared === undefined) {
      return false
    }
    if (tagSpec === undefined || tagSpec.mode !== 'write') {
      return this.#failNotice(
        'Tag write blocked',
        tagSpec === undefined
          ? `PLC tag "${action.tag}" is not declared in spec.tags.`
          : `PLC tag "${label}" is read-only and cannot be written by writeTag.`,
      )
    }
    const bridge = this.#tagBridge
    if (bridge === undefined) {
      return this.#failNotice(
        'PLC tag bridge unavailable',
        `Tag "${label}" can only be written inside Ignition Perspective or Studio HMI Preview.`,
      )
    }
    const { tagPath, value, inputsSummary } = prepared.evaluatedPayload
    const res = await dispatchGuardedJdeWrite<TagWriteResult>(this.#host, {
      bindingKey: `tag:${action.tag}`,
      orchestration: `tag:${action.tag}`,
      label: `Write PLC Tag (${label})`,
      mode: 'app',
      inputsSummary,
      failureHeadline: `Could not write tag "${label}"`,
      resolvedInputs: { tagKey: action.tag, tagPath, value },
      mappedPayload: { tagKey: action.tag, tagPath, value },
      intent: compileTagWriteIntent({ tagKey: action.tag, tagPath, value }),
      scopeKey: (ticket) =>
        tagWriteScopeKey(
          { stackId: ticket.scopeId, branchPlant: ticket.branchPlant },
          ticket.envelope.environment,
          ticket.envelope.targetIdentity,
          tagPath,
        ),
      isFresh: () => this.#isPreparedFresh(prepared),
      invoke: async (attempt) => {
        const executed = await executeIntent(attempt, {
          tagBridge: bridge,
          expectedKind: 'tag',
          effectMode: this.#env.effectMode,
        })
        if (executed.kind !== 'tag') {
          throw new JdeConfigurationError(
            'Durable tag write intent returned a non-tag execution result.',
          )
        }
        return executed.result
      },
      classifyResult: (result) => classifyTagWriteResult(result, value, tagPath),
      formatUncertainNotice: (message) => ({
        headline: `Tag write unconfirmed for "${label}"`,
        guidance: `${message} Verify the PLC tag value in Ignition before acknowledging reconciliation; repeats and conflicting writes to this tag are blocked.`,
      }),
    })
    return res.ok
  }

  #runWriteTagAction(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'writeTag' }>,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    if (action.confirm !== true) {
      return this.#executeWriteTag(spec, action, item)
    }
    const tagSpec = spec.tags?.[action.tag]
    const label = tagSpec?.label ?? action.tag
    const valueText = evaluateText(action.value, this.context(item))
    const prepared = this.#prepareWriteTag(spec, action, item, gate.createConfirmToken())
    if (prepared === undefined) {
      return Promise.resolve(false)
    }
    this.#promptConfirm({
      title: `Write PLC tag "${label}"?`,
      message: `Set ${tagSpec?.defaultPath ?? action.tag} to "${valueText}"?`,
      actionLabel: 'Write Tag',
      destination: `PLC ${tagSpec?.defaultPath ?? action.tag}`,
      confirmToken: prepared.confirmToken,
      run: () => this.#executeWriteTag(spec, action, item, prepared),
      remaining,
      item,
    })
    return Promise.resolve(false)
  }

  #resetSessionState(spec: StackSpec): void {
    this.#state = { ...spec.initialState }
    this.#stateRevision += 1
    this.#tableBaselines.clear()
    this.#editedTableRows.clear()
    this.#scopedQueryStateKeys.clear()
    this.#fieldErrors = {}
    this.#formErrors = []
    this.#notice = undefined
    this.#dirty = false
    void this.clearDraft()
    this.#onChange()
  }

  #runCollectionAction(
    action: Extract<StackAction, { type: 'collection' }>,
    item?: Record<string, unknown>,
  ): boolean {
    const currentRows = toRowRecords(this.#state[action.target])
    const result = applyCollectionAction(currentRows, action, this.context(item))
    if (!result.ok) {
      this.#notice = {
        status: 'failure',
        headline: 'Could not update list',
        guidance: result.error ?? 'Collection update was rejected.',
      }
      this.#onChange()
      return false
    }
    if (result.changed) {
      const baseState = clearStaleSelectionsForStateKey(this.#state, action.target, this.#spec)
      this.#state = { ...baseState, [action.target]: [...result.rows] }
      this.#stateRevision += 1
      this.#tableBaselines.delete(action.target)
      this.#editedTableRows.delete(action.target)
      this.#dirty = true
      this.#scheduleDraftPersist(action.target)
      this.#onChange()
      this.#evaluateReactiveResources()
    }
    return true
  }

  #isUiStateAction(
    action: StackAction,
  ): action is Extract<
    StackAction,
    { type: 'setState' | 'collection' | 'resetState' | 'navigate' | 'closeDrawer' }
  > {
    return (
      action.type === 'setState' ||
      action.type === 'collection' ||
      action.type === 'resetState' ||
      action.type === 'navigate' ||
      action.type === 'closeDrawer'
    )
  }

  #runUiStateAction(
    spec: StackSpec,
    action: Extract<
      StackAction,
      { type: 'setState' | 'collection' | 'resetState' | 'navigate' | 'closeDrawer' }
    >,
    item?: Record<string, unknown>,
  ): boolean {
    if (action.type === 'setState') {
      this.setState(action.key, evaluateExpr(action.value, this.context(item)))
      return true
    }
    if (action.type === 'collection') {
      return this.#runCollectionAction(action, item)
    }
    if (action.type === 'resetState') {
      this.#resetSessionState(spec)
      return true
    }
    if (action.type === 'navigate') {
      return this.#runNavigate(spec, action)
    }
    this.closeDrawer()
    return true
  }

  #emitFeedback(tone: 'success' | 'error' | 'warning', message?: string, speak?: string): void {
    this.#lastFeedback = {
      id: ++this.#feedbackSeq,
      tone,
      ...(message !== undefined && message !== '' ? { message } : {}),
      ...(speak !== undefined && speak !== '' ? { speak } : {}),
    }
  }

  #activateSlotContainingField(
    blocks: readonly StackBlock[],
    fieldId: string | undefined,
    stateKey: string | undefined,
  ): boolean {
    for (const block of blocks) {
      if (block.kind === 'form') {
        const hit = block.fields.some(
          (f) =>
            (fieldId !== undefined && f.id === fieldId) ||
            (stateKey !== undefined && f.stateKey === stateKey),
        )
        if (hit) {
          return true
        }
        continue
      }
      for (const slot of getBlockChildLists(block)) {
        if (this.#activateSlotContainingField(slot.blocks, fieldId, stateKey)) {
          this.#activeTabs = { ...this.#activeTabs, [block.id]: slot.slot }
          return true
        }
      }
    }
    return false
  }

  #runFocusFieldAction(action: Extract<StackAction, { type: 'focusField' }>): boolean {
    const activeCardId = this.#drawerCardId ?? this.#currentCardId
    const activeCard = this.#spec?.cards.find((c) => c.id === activeCardId)
    if (activeCard !== undefined) {
      this.#activateSlotContainingField(activeCard.blocks, action.fieldId, action.stateKey)
    }
    this.#lastFocusRequest = {
      id: ++this.#focusSeq,
      ...(action.fieldId ? { fieldId: action.fieldId } : {}),
      ...(action.stateKey ? { stateKey: action.stateKey } : {}),
    }
    this.#onChange()
    return true
  }

  #runAssertAction(
    action: Extract<StackAction, { type: 'assert' }>,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): boolean {
    const ctx = this.context(item)
    if (evaluatePredicate(action.when, ctx)) {
      return true
    }
    const message = evaluateText(action.message, ctx).trim() || 'Check the entered values.'
    const title = action.title !== undefined ? evaluateText(action.title, ctx).trim() : undefined
    if (action.severity === 'warn') {
      this.#promptConfirm({
        title: title || 'Warning — review before continuing',
        message,
        actionLabel: 'Continue anyway',
        run: async () => true,
        remaining,
        item,
      })
      return false
    }
    this.#notice = { status: 'failure', headline: title || 'Check failed', guidance: message }
    this.#emitFeedback('error', message)
    this.#onChange()
    return false
  }

  #runConfirmAction(
    action: Extract<StackAction, { type: 'confirm' }>,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): boolean {
    const ctx = this.context(item)
    const title = evaluateText(action.title, ctx).trim() || 'Confirm action?'
    const message = evaluateText(action.message, ctx).trim() || 'Continue with this action?'
    const nextSteps = [...(action.onConfirm ?? []), ...remaining]
    this.#promptConfirm({
      title,
      message,
      actionLabel: action.actionLabel?.trim() || 'Confirm',
      run: async () => true,
      remaining: nextSteps,
      item,
    })
    return false
  }

  async #runScanMatchAction(
    action: Extract<StackAction, { type: 'scanMatch' }>,
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const match = evaluateScanMatch(action, this.context(item), this.#lastScannedValue)
    if (match.status !== 'matched') {
      if (action.onNoMatch && action.onNoMatch.length > 0) {
        const res = await this.runActions(action.onNoMatch, item)
        return res === 'completed'
      }
      this.#notice = {
        status: 'failure',
        headline: match.status === 'ambiguous' ? 'Multiple matching lines' : 'No matching line',
        guidance: match.reason,
      }
      this.#emitFeedback('error', match.reason)
      this.#onChange()
      return false
    }
    const resolvedQty = match.quantity ?? 1
    const matchedItem: Record<string, unknown> = {
      ...match.row,
      __matchedQty: resolvedQty,
    }
    if (action.targetStateKey) {
      this.setState(action.targetStateKey, matchedItem)
    }
    if (action.quantityStateKey) {
      this.setState(action.quantityStateKey, resolvedQty)
    }
    if (action.onMatch && action.onMatch.length > 0) {
      const outcome = await this.runActions(action.onMatch, matchedItem)
      return outcome === 'completed'
    }
    return true
  }

  #runFeedbackAction(
    action: Extract<StackAction, { type: 'feedback' }>,
    item?: Record<string, unknown>,
  ): boolean {
    const ctx = this.context(item)
    const message =
      action.message !== undefined ? evaluateText(action.message, ctx).trim() : undefined
    const speak = action.speak !== undefined ? evaluateText(action.speak, ctx).trim() : undefined
    this.#emitFeedback(action.tone, message, speak)
    this.#onChange()
    return true
  }

  #isFlowControlAction(
    action: StackAction,
  ): action is Extract<
    StackAction,
    { type: 'scanMatch' | 'assert' | 'confirm' | 'feedback' | 'focusField' | 'if' }
  > {
    return (
      action.type === 'scanMatch' ||
      action.type === 'assert' ||
      action.type === 'confirm' ||
      action.type === 'feedback' ||
      action.type === 'focusField' ||
      action.type === 'if'
    )
  }

  async #runFlowControlAction(
    action: Extract<
      StackAction,
      { type: 'scanMatch' | 'assert' | 'confirm' | 'feedback' | 'focusField' | 'if' }
    >,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    switch (action.type) {
      case 'scanMatch':
        return this.#runScanMatchAction(action, item)
      case 'assert':
        return this.#runAssertAction(action, remaining, item)
      case 'confirm':
        return this.#runConfirmAction(action, remaining, item)
      case 'feedback':
        return this.#runFeedbackAction(action, item)
      case 'focusField':
        return this.#runFocusFieldAction(action)
      case 'if':
        return true
      default:
        return assertNever(action)
    }
  }

  #failNotice(headline: string, guidance: string): false {
    this.#notice = { status: 'failure', headline, guidance }
    this.#onChange()
    return false
  }

  async #fetchFreshnessReply(
    e1: EnterpriseOne,
    binding: QueryBinding,
    resolvedInputs: Readonly<Record<string, unknown>>,
    inputsSummary: string,
    ticket: SessionWorkTicket,
  ): Promise<{ readonly ok: true; readonly reply: unknown } | { readonly ok: false }> {
    const startedAt = this.#env.now()
    const invoked = await invokeQuery(e1, binding, resolvedInputs)
    if (!ticket.isCurrent()) {
      return { ok: false }
    }
    if (invoked.kind === 'thrown') {
      ticket.commit(() => {
        this.#recordActivity({
          orchestration: binding.name,
          label: `Freshness check (${binding.label})`,
          mode: 'query',
          status: invoked.thrown.status,
          durationMs: Math.max(0, this.#env.now() - startedAt),
          message: invoked.thrown.message,
          inputsSummary,
        })
        this.#failNotice(
          'Live freshness check failed — update not sent',
          `${invoked.thrown.message} Refresh live JD Edwards data before retrying.`,
        )
      })
      return { ok: false }
    }
    ticket.commit(() => {
      this.#recordActivity({
        orchestration: binding.name,
        label: `Freshness check (${binding.label})`,
        mode: 'query',
        status: invoked.outcome.status,
        durationMs: Math.max(0, this.#env.now() - startedAt),
        message: invoked.outcome.message,
        inputsSummary,
      })
    })
    if (invoked.outcome.status !== 'success') {
      ticket.commit(() => {
        this.#failNotice(
          'Live freshness check failed — update not sent',
          `${invoked.outcome.message} Nothing was posted to JD Edwards.`,
        )
      })
      return { ok: false }
    }
    return { ok: true, reply: invoked.reply }
  }

  #applyFreshnessResult(
    action: Extract<StackAction, { type: 'freshnessCheck' }>,
    binding: OrchestrationBinding,
    ctx: EvalContext,
    stagedRows: readonly Readonly<Record<string, unknown>>[],
    reply: unknown,
  ): boolean {
    const extracted = binding.resultPath ? readPath(reply, binding.resultPath) : reply
    const compared = compareRows(stagedRows, extractRowsForCompare(extracted), {
      keys: action.keys,
      expect: action.expect,
      truncated: isTruncatedJdeReply(reply),
    })
    if (compared.status !== 'fresh') {
      const custom = action.message !== undefined ? evaluateText(action.message, ctx).trim() : ''
      return this.#failNotice(
        compared.truncated
          ? 'Freshness check incomplete — update not sent'
          : 'Live data changed — update not sent',
        custom !== '' ? `${custom} (${compared.summary})` : compared.summary,
      )
    }
    if (action.targetStateKey?.trim()) {
      this.#scopedQueryStateKeys.add(action.targetStateKey.trim())
      this.#state = { ...this.#state, [action.targetStateKey.trim()]: extracted }
    }
    this.#clearOfflineSnapshotGuard()
    this.#onChange()
    return true
  }

  async #runFreshnessCheck(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'freshnessCheck' }>,
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const binding = spec.orchestrations[action.binding]
    const e1 = this.#e1
    if (this.#disposed || binding === undefined || binding.mode !== 'query' || e1 === undefined) {
      return this.#failNotice(
        'Freshness check unavailable — update not sent',
        'Live JD Edwards verification query is unavailable. Nothing was posted.',
      )
    }
    const ctx = this.context(item)
    const resolvedInputs = resolveInputs(action.inputs, ctx)
    const stagedRows = extractRowsForCompare(readPath(this.#state, action.stagedRowsPath))
    const ok = await this.#runWork<boolean>(
      'work',
      async (ticket) => {
        const fetched = await this.#fetchFreshnessReply(
          e1,
          binding,
          resolvedInputs,
          summarizeInputs(resolvedInputs),
          ticket,
        )
        if (!fetched.ok) {
          return false
        }
        return (
          ticket.commit(() =>
            this.#applyFreshnessResult(action, binding, ctx, stagedRows, fetched.reply),
          ) === true
        )
      },
      { onRejected: () => false },
    )
    return ok === true
  }

  #runPrintLabelAction(
    spec: StackSpec,
    action: Extract<StackAction, { type: 'printLabel' }>,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    if (action.confirm !== true) {
      return runSessionPrintLabel(this.#host, spec, action, item)
    }
    const ctx = this.context(item)
    const endpoint = action.printerEndpoint
      ? evaluateText(action.printerEndpoint, ctx).trim()
      : undefined
    const copiesRaw = action.copies !== undefined ? evaluateExpr(action.copies, ctx) : 1
    const copiesText =
      typeof copiesRaw === 'number' || typeof copiesRaw === 'string' ? String(copiesRaw) : '1'
    const destination =
      action.format === 'zpl'
        ? `Printer ${endpoint || 'default Zebra printer'}`
        : `Report ${action.binding ?? action.label}`
    this.#promptConfirm({
      title: `Print "${action.label}"?`,
      message: `Send "${action.label}" to ${destination}?`,
      actionLabel: 'Print label',
      destination,
      facts: [
        { key: 'Label', value: action.label },
        ...(action.format === 'zpl' ? [{ key: 'Copies', value: copiesText }] : []),
        ...(endpoint ? [{ key: 'Printer', value: endpoint }] : []),
      ],
      run: () => runSessionPrintLabel(this.#host, spec, action, item),
      remaining,
      item,
    })
    return Promise.resolve(false)
  }

  async #runSingle(
    action: StackAction,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const spec = this.#spec
    if (spec === undefined) {
      return false
    }
    if (this.#isShellHostAction(action)) {
      return this.#runShellHostAction(action, item)
    }
    if (this.#isUiStateAction(action)) {
      return this.#runUiStateAction(spec, action, item)
    }
    if (this.#isFlowControlAction(action)) {
      return this.#runFlowControlAction(action, remaining, item)
    }
    switch (action.type) {
      case 'callOrchestration':
        return this.#runCallAction(spec, action, remaining, item)
      case 'runScript':
        return this.#runScriptAction(spec, action, remaining, item)
      case 'printLabel':
        return this.#runPrintLabelAction(spec, action, remaining, item)
      case 'runUbe':
        return this.#runUbeAction(action, remaining, item)
      case 'writeTag':
        return this.#runWriteTagAction(spec, action, remaining, item)
      case 'runTransaction':
        return this.#runTransactionAction(spec, action, remaining, item)
      case 'freshnessCheck':
        return this.#runFreshnessCheck(spec, action, item)
      default:
        return assertNever(action)
    }
  }
}
