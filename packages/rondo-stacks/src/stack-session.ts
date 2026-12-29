import {
  assertNever,
  createResourceCache,
  extractNextPageHref,
  type EnterpriseOne,
  type MediaObjectDownloadResult,
  type ResourceCache,
  type UbeJobStatusResult,
  type UbePdfDownloadResult,
  type UbeSubmitRequest,
  type UbeSubmitResult,
} from '@tamesystems/rondo-host'

import { findActiveScanField, type ActiveInteractionScope } from './block-viewmodels.ts'
import type { StackDraftRecord } from './draft-store.ts'
import { ORPHANED_TRANSACTION_ID } from './run-plan.ts'
import { sameEffectScope, type EffectScope } from './scope-key.ts'
import {
  formatWriteBlockedMessage,
  inspectMutationCheckpointSync,
  isWriteBlockedEffectMode,
  mutationCheckpointTokenKey,
  readBulkLedgerAsync,
  readMutationCheckpointAsync,
  readWhileBulkIdle,
  requireStackEffectMode,
  type BulkLedgerRecord,
  type MutationCheckpoint,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import { extractThrownNoticeMeta, type JdeOutcome, type JdeOutcomeStatus } from './classify.ts'
import { isTruncatedJdeReply } from './compare.ts'
import { enforceSessionApprovalPep, entitlementDeniedReasonForContext } from './approval-pep.ts'
import { enforceEffectRealmHost, isOfflineMockEnterpriseOne } from './effect-realm.ts'
import { evaluatePredicate, evaluateText, readPath, type EvalContext } from './eval.ts'
import {
  buildSessionExecutionEnvelope,
  sessionEnvelopeIdentityKey,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import type {
  PublishStackOptions,
  PublishStackResult,
  RollbackStackOptions,
  StackCatalogConfig,
} from './jde-catalog.ts'
import { sameOperatingContext, type HostOperatingContext } from './host-controller.ts'
import {
  findBadQualityDeclaredTags,
  findBadQualityTagsForCall,
  type StackTagBridge,
  type TagQualityFault,
  type TagSnapshot,
} from './ignition-tags.ts'
import {
  compileBindingWriteIntent,
  invokeMutation,
  invokeQuery,
  resolveBindingCommitmentPayload,
  type InvokeBindingReplied,
} from './invoke-binding.ts'
import { recoverInterruptedRunsForSpecAsync, type JournalRunRecord } from './mutation-journal.ts'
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
import type { ActiveReadSnapshot } from './read-snapshot-store.ts'
import { computeCafeOneSignalPatch } from './resources.ts'
import {
  classifyScannedBarcode,
  evaluateScanSubmission,
  parseGs1Barcode,
  type ClassifiedScan,
} from './scan.ts'
import {
  addSessionNativeAttachmentNote,
  downloadSessionNativeAttachmentFile,
  loadSessionNativeAttachments,
  sendSessionEmailSummary,
  uploadSessionBinaryAttachment,
  uploadSessionNativeAttachmentFile,
} from './session-attachments.ts'
import { retrySessionFailedBulkRows, runSessionBulkAction } from './session-bulk.ts'
import {
  clearSessionOfflineSnapshotGuard,
  evaluateSessionReactiveResources,
  hydrateSessionCardServices,
  invalidateSessionResources,
  loadSessionMoreRows,
  recordSessionLiveSnapshotRead,
  trySessionFallbackOfflineSnapshot,
  type SessionReactiveResourcesPort,
} from './session-reactive-resources.ts'
import {
  runSessionAcknowledgeReconcileCommand,
  runSessionAcknowledgeRecoveredBulkCommand,
  runSessionPublishCatalogCommand,
  runSessionReconcileCheckCommand,
  runSessionRollbackCatalogCommand,
  type SessionReconcilePort,
} from './session-reconcile.ts'
import { runSessionScriptAction, type SessionScriptsPort } from './session-scripts.ts'
import {
  isShellHostAction,
  runSessionFlowControlAction,
  runSessionFreshnessCheck,
  runSessionPrintLabelAction,
  runSessionShellHostAction,
  runSessionUbeAction,
  runSessionUiStateAction,
  runSessionWriteTagAction,
  type SessionShellActionsPort,
} from './session-shell-actions.ts'
import {
  addSessionTableRow,
  bulkUpdateSessionTableCells,
  clearSessionDraft,
  deleteSessionTableRow,
  discardSessionPendingDraft,
  hydrateDraftForCurrentScope,
  pasteSessionTableCells,
  resumeSessionPendingDraft,
  revertSessionTableEdits,
  scheduleSessionDraftPersist,
  updateSessionTableCell,
  type SessionTableDraftsPort,
} from './session-table-drafts.ts'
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
  type SessionFsmSnapshot,
} from './session-fsm.ts'
import {
  actionsRequireFormValidation,
  clearStaleSelectionsForStateKey,
  extractResult,
  filterReadOnlyActions,
  findMatchingEditableTable,
  isPlainRecord,
  MAX_ACTIVITY_ENTRIES,
  needsConfirmation,
  outcomeHeadline,
  readCafeOneOverrides,
  resolveInputs,
  resolveRepeatingRows,
  summarizeGridErrors,
  summarizeInputs,
  validateFormFields,
  validateFormRulesBySeverity,
  type CallAction,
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
  StackSpec,
  TableBulkActionSpec,
} from './spec.ts'
import { collectTableValidationErrors, readAllowedUrlParams } from './table-utils.ts'
import {
  buildMutationCurrentAuthority,
  collectConfirmationFacts,
  countRenderedRows,
  hasHostAuthoritySnapshotChanged,
  hostAuthorityFingerprint,
  INITIAL_RECONCILE_CHECK,
  isFlowControlAction,
  isUiStateAction,
  matchesReadback,
  maybeBuildConfirmationCommitment,
  refreshApprovalPolicyContext,
  unwrapRootOrchestrationClient,
  type AcknowledgeReconcileOptions,
  type AcknowledgeRecoveredBulkOptions,
  type ActionRunOutcome,
  type ActivePdfPreview,
  type ActivityLogEntry,
  type BulkRunProgress,
  type BulkRunSummary,
  type CheckPendingReconcileOptions,
  type ExecutionNotice,
  type PendingConfirmation,
  type PendingConfirmationFact,
  type ReconcileCheckState,
  type SessionEpochTicket,
  type SessionFeedbackEvent,
  type SessionFocusRequest,
  type SessionOperatorCommand,
  type StackSessionSnapshot,
} from './session-types.ts'

export type {
  AcknowledgeReconcileOptions,
  AcknowledgeRecoveredBulkOptions,
  ActionRunOutcome,
  ActivePdfPreview,
  ActivityLogEntry,
  BulkRunProgress,
  BulkRunSummary,
  CheckPendingReconcileOptions,
  ExecutionNotice,
  PendingConfirmation,
  PendingConfirmationFact,
  ReconcileCheckState,
  SessionFeedbackEvent,
  SessionFocusRequest,
  SessionOperatorCommand,
  StackSessionSnapshot,
}

// Pure session controller for executing a StackSpec (zero UI runtime dependency).

export class StackSession {
  #spec: StackSpec | undefined
  #e1: EnterpriseOne | undefined
  #lastHostAuthorityFingerprint: string | undefined
  #lastRootClient: unknown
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
  readonly #tableDraftsPort: SessionTableDraftsPort
  readonly #shellActionsPort: SessionShellActionsPort
  readonly #reactiveResourcesPort: SessionReactiveResourcesPort
  readonly #reconcilePort: SessionReconcilePort
  readonly #scriptsPort: SessionScriptsPort

  constructor(onChange: () => void, runtimeEnv: StackRuntimeEnv) {
    this.#onChange = () => {
      if (!this.#disposed) {
        onChange()
      }
    }
    this.#env = runtimeEnv
    this.#host = this.#createControllerHost()
    this.#tableDraftsPort = this.#createTableDraftsPort()
    this.#shellActionsPort = this.#createShellActionsPort()
    this.#reactiveResourcesPort = this.#createReactiveResourcesPort()
    this.#reconcilePort = this.#createReconcilePort()
    this.#scriptsPort = this.#createScriptsPort()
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

  #createTableDraftsPort(): SessionTableDraftsPort {
    return {
      env: this.#env,
      tableBaselines: this.#tableBaselines,
      editedTableRows: this.#editedTableRows,
      getSpec: () => this.#spec,
      getEnterpriseOne: () => this.#e1,
      getBranchPlant: () => this.#branchPlant,
      getState: () => this.#state,
      setStateRecord: (next) => {
        this.#state = next
      },
      bumpStateRevision: () => {
        this.#stateRevision += 1
      },
      markDirty: () => {
        this.#dirty = true
      },
      context: (item) => this.context(item),
      notify: () => this.#onChange(),
      captureEpochTicket: () => this.#captureEpochTicket(),
      evaluateReactiveResources: () => this.#evaluateReactiveResources(),
      getActiveDraftScopeKey: () => this.#activeDraftScopeKey,
      setActiveDraftScopeKey: (scopeKey) => {
        this.#activeDraftScopeKey = scopeKey
      },
      getDraftRevision: () => this.#draftRevision,
      setDraftRevision: (revision) => {
        this.#draftRevision = revision
      },
      getPendingDraft: () => this.#pendingDraft,
      setPendingDraft: (draft) => {
        this.#pendingDraft = draft
      },
      setDraftError: (message) => {
        this.#draftError = message
      },
      getDraftWriteQueue: () => this.#draftWriteQueue,
      setDraftWriteQueue: (queue) => {
        this.#draftWriteQueue = queue
      },
    }
  }

  #createShellActionsPort(): SessionShellActionsPort {
    return {
      host: this.#host,
      tableBaselines: this.#tableBaselines,
      editedTableRows: this.#editedTableRows,
      scopedQueryStateKeys: this.#scopedQueryStateKeys,
      unfinishedUbeJobs: this.#unfinishedUbeJobs,
      captureEpochTicket: () => this.#captureEpochTicket(),
      buildActiveEnvelope: () => this.#buildActiveEnvelope(),
      awaitRecoveryBarrier: () => this.#awaitRecoveryBarrier(),
      getTagBridge: () => this.#tagBridge,
      capturePreparedEnvelope: (k, p, t) => this.#capturePreparedEnvelope(k, p, t),
      isPreparedFresh: (p) => this.#isPreparedFresh(p),
      runUbeReport: (request) => this.runUbeReport(request),
      getActiveUbeRun: () => this.#activeUbeRun,
      setActiveUbeRun: (run) => {
        this.#activeUbeRun = run
      },
      setActivePdfPreview: (preview) => {
        this.#activePdfPreview = preview
      },
      getLastScannedValue: () => this.#lastScannedValue,
      getCurrentCardId: () => this.#currentCardId,
      getDrawerCardId: () => this.#drawerCardId,
      getActiveTabs: () => this.#activeTabs,
      setActiveTabs: (tabs) => {
        this.#activeTabs = tabs
      },
      emitFeedback: (tone, message, speak) => {
        this.#lastFeedback = {
          id: ++this.#feedbackSeq,
          tone,
          ...(message !== undefined && message !== '' ? { message } : {}),
          ...(speak !== undefined && speak !== '' ? { speak } : {}),
        }
      },
      requestFocus: (fieldId, stateKey) => {
        this.#lastFocusRequest = {
          id: ++this.#focusSeq,
          ...(fieldId ? { fieldId } : {}),
          ...(stateKey ? { stateKey } : {}),
        }
      },
      setState: (key, value) => this.setState(key, value),
      bumpStateRevision: () => {
        this.#stateRevision += 1
      },
      markDirty: () => {
        this.#dirty = true
      },
      scheduleDraftPersist: (changedKey) => this.#scheduleDraftPersist(changedKey),
      evaluateReactiveResources: () => this.#evaluateReactiveResources(),
      canNavigateTo: (cardId) => this.canNavigateTo(cardId),
      setValidationErrors: (fieldErrors, formErrors) => {
        this.#fieldErrors = fieldErrors
        this.#formErrors = formErrors
      },
      openDrawerCard: (spec, cardId) => {
        this.#drawerCardId = cardId
        this.#cancelPendingScans()
        this.#fieldErrors = {}
        this.#formErrors = []
        this.#onChange()
        this.#triggerOnEnter(spec, cardId)
        this.#hydrateCardServices(spec, cardId)
        this.#evaluateReactiveResources()
      },
      navigateToMainCard: (spec, cardId) => {
        this.#currentCardId = cardId
        this.#drawerCardId = undefined
        this.#stateRevision += 1
        this.#cancelPendingScans()
        this.#fieldErrors = {}
        this.#formErrors = []
        this.#notice = undefined
        this.#onChange()
        this.#triggerOnEnter(spec, cardId)
        this.#hydrateCardServices(spec, cardId)
        this.#evaluateReactiveResources()
      },
      resetSessionState: (spec) => this.#resetSessionState(spec),
      closeDrawer: () => this.closeDrawer(),
    }
  }

  #createReactiveResourcesPort(): SessionReactiveResourcesPort {
    return {
      host: this.#host,
      resourceSignatures: this.#resourceSignatures,
      resourceGen: this.#resourceGen,
      activeSnapshots: this.#activeSnapshots,
      nextPageLinks: this.#nextPageLinks,
      scopedQueryStateKeys: this.#scopedQueryStateKeys,
      getBranchPlant: () => this.#branchPlant,
      getCurrentCardId: () => this.#currentCardId,
      getDrawerCardId: () => this.#drawerCardId,
      isCardHydrationCurrent: (myRun, epochTicket, cardId) =>
        !this.#disposed &&
        epochTicket.isCurrent() &&
        myRun === this.#runSeq &&
        (this.#currentCardId === cardId || this.#drawerCardId === cardId),
      captureHydrationRunToken: () => ({
        myRun: this.#runSeq,
        epochTicket: this.#captureEpochTicket(),
      }),
      captureEpochTicket: () => this.#captureEpochTicket(),
      getEntitlementDeniedReason: () => this.#entitlementDeniedReason(),
      setIncompleteRowsNotice: (shownRows) => this.#setIncompleteRowsNotice(shownRows),
      setOfflineSnapshotNeedsFreshness: (needsFreshness) => {
        this.#offlineSnapshotNeedsFreshness = needsFreshness
      },
    }
  }

  #createReconcilePort(): SessionReconcilePort {
    return {
      host: this.#host,
      scopedQueryStateKeys: this.#scopedQueryStateKeys,
      getPendingReconcile: () => this.#pendingReconcile,
      clearPendingReconcile: () => {
        this.#pendingReconcile = undefined
      },
      getReconcileCheck: () => this.#reconcileCheck,
      setReconcileCheck: (next) => {
        this.#reconcileCheck = next
      },
      getRecoveredBulk: () => this.#recoveredBulk,
      clearRecoveredBulk: () => {
        this.#recoveredBulk = undefined
      },
      recheckAsyncMutationCheckpoint: (scope) => {
        void this.#checkAsyncMutationCheckpoint(scope, this.#captureEpochTicket(scope))
      },
    }
  }

  #createScriptsPort(): SessionScriptsPort {
    return {
      host: this.#host,
      getEffectScope: () => this.#effectScope(),
      navigateForScript: (spec, cardId) => {
        this.#currentCardId = cardId
        this.#triggerOnEnter(spec, cardId)
      },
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
    readonly commitment?: PendingConfirmation['commitment']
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
      ...(options.commitment !== undefined ? { commitment: options.commitment } : {}),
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
    return entitlementDeniedReasonForContext(
      this.#spec?.meta.requiredEntitlements,
      this.#operatingContext,
      this.#e1?.user,
    )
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
    if (isWriteBlockedEffectMode(effectMode, isOfflineMockEnterpriseOne(this.#e1))) {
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
    const guardedHost = enforceEffectRealmHost(this.#env, enterpriseOne)
    const authorityChanged = hasHostAuthoritySnapshotChanged(
      this.#lastHostAuthorityFingerprint,
      this.#lastRootClient,
      guardedHost,
      this.#activeRoles,
      roles,
    )
    this.#lastHostAuthorityFingerprint = hostAuthorityFingerprint(guardedHost)
    this.#lastRootClient = unwrapRootOrchestrationClient(guardedHost.client)
    this.#e1 = guardedHost
    this.#spec = spec
    this.#activeRoles = roles
    const nextEnvelope = buildSessionExecutionEnvelope({
      spec,
      enterpriseOne: guardedHost,
      branchPlant: this.#branchPlant,
      targetIdentity: this.#env.targetIdentity,
    })
    const nextEnvelopeKey = sessionEnvelopeIdentityKey(nextEnvelope)
    if (
      this.#activeSpecId === spec.meta.id &&
      this.#activeUrlSearch === urlSearch &&
      this.#activeEnvelopeKey === nextEnvelopeKey
    ) {
      if (authorityChanged) {
        this.#advanceEpoch()
        this.#pendingConfirm = undefined
      }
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

  /** Forces declared reactive resources to re-fetch immediately. */
  invalidateResources(resourceIds?: readonly string[]): void {
    invalidateSessionResources(this.#reactiveResourcesPort, resourceIds)
  }

  #evaluateReactiveResources(): void {
    evaluateSessionReactiveResources(this.#reactiveResourcesPort)
  }

  #clearOfflineSnapshotGuard(): void {
    clearSessionOfflineSnapshotGuard(this.#reactiveResourcesPort)
  }

  /** Invalidates and re-fetches reactive resources to refresh any active offline snapshots. */
  refreshOfflineSnapshots(): void {
    this.invalidateResources()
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
      const recovered = await recoverInterruptedRunsForSpecAsync(scope, this.#env, this.#spec)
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
    return loadSessionMoreRows(this.#reactiveResourcesPort, rowsPath)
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

  #hydrateCardServices(spec: StackSpec, cardId: string): void {
    hydrateSessionCardServices(this.#reactiveResourcesPort, spec, cardId)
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

  async #runReconcileCheckCommand(options?: CheckPendingReconcileOptions): Promise<boolean> {
    return runSessionReconcileCheckCommand(this.#reconcilePort, options)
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
    options?: {
      readonly expectedEnvelope?: SessionExecutionEnvelope | undefined
      readonly approvalDecision?: 'approve' | 'reject' | undefined
    },
  ): Promise<boolean> {
    const cmd: SessionOperatorCommand = {
      kind: 'enqueue-offline',
      bindingKey,
      inputs,
      item,
      approvalDecision: options?.approvalDecision,
      expectedEnvelope: options?.expectedEnvelope,
    }
    return (await this.executeOperatorCommand(cmd)) === true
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
          { expectedToken: command.displayedToken, expectedEnvelope: command.expectedEnvelope },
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
          {
            expectedEnvelope: command.expectedEnvelope,
            approvalDecision: command.approvalDecision,
          },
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
    return runSessionPublishCatalogCommand(this.#reconcilePort, options, config, expectedEnvelope)
  }

  async #runRollbackCatalogCommand(
    options: RollbackStackOptions,
    config: StackCatalogConfig | undefined,
    expectedEnvelope: SessionExecutionEnvelope | undefined,
  ): Promise<PublishStackResult | undefined> {
    return runSessionRollbackCatalogCommand(this.#reconcilePort, options, config, expectedEnvelope)
  }

  async #runAcknowledgeReconcileCommand(
    options: AcknowledgeReconcileOptions | undefined,
  ): Promise<boolean> {
    return runSessionAcknowledgeReconcileCommand(this.#reconcilePort, options)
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
        () => readBulkLedgerAsync(scope, this.#env, this.#checkpointReadFilter()),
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
    return runSessionAcknowledgeRecoveredBulkCommand(this.#reconcilePort, options)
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
    this.#advanceEpoch()
    this.#pendingConfirm = undefined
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
    this.#advanceEpoch()
    this.#pendingConfirm = undefined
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

  async #hydrateDraftForCurrentScope(epochTicket: SessionEpochTicket): Promise<void> {
    await hydrateDraftForCurrentScope(this.#tableDraftsPort, epochTicket)
  }

  /** Applies the pending recovered draft snapshot to session state and adopts its revision. */
  resumePendingDraft(): void {
    resumeSessionPendingDraft(this.#tableDraftsPort)
  }

  /** Discards a pending recovered draft snapshot and removes it from durable storage. */
  async discardPendingDraft(): Promise<void> {
    await discardSessionPendingDraft(this.#tableDraftsPort)
  }

  /** Clears the current scope's persisted draft without resetting unrelated state. */
  async clearDraft(): Promise<void> {
    await clearSessionDraft(this.#tableDraftsPort)
  }

  #scheduleDraftPersist(changedKey?: string): void {
    scheduleSessionDraftPersist(this.#tableDraftsPort, changedKey)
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

  /** Restores an editable grid to its pre-edit snapshot and clears modified-row highlights. */
  revertTableEdits(rowsPath: string): void {
    revertSessionTableEdits(this.#tableDraftsPort, rowsPath)
  }

  /** Appends a new editable row to a state array for multi-line repeating grid entry. */
  addTableRow(rowsPath: string, template?: Readonly<Record<string, LiteralValue>>): void {
    addSessionTableRow(this.#tableDraftsPort, rowsPath, template)
  }

  /** Removes a row at `rowIndex` from a state array for multi-line repeating grid entry. */
  deleteTableRow(rowsPath: string, rowIndex: number): void {
    deleteSessionTableRow(this.#tableDraftsPort, rowsPath, rowIndex)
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
    updateSessionTableCell(this.#tableDraftsPort, rowsPath, rowIndex, columnKey, value)
  }

  /** Updates one editable column across multiple selected row indices in a single pass. */
  bulkUpdateTableCells(
    rowsPath: string,
    rowIndices: readonly number[],
    columnKey: string,
    value: unknown,
  ): void {
    bulkUpdateSessionTableCells(this.#tableDraftsPort, rowsPath, rowIndices, columnKey, value)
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
    return pasteSessionTableCells(this.#tableDraftsPort, options)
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

  async #prepareMutationUnit(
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
    item: Record<string, unknown> | undefined,
    hasCommitment: boolean,
  ): Promise<{ readonly unit?: PreparedDispatchUnit | undefined; readonly stale: boolean }> {
    const refreshed = await refreshApprovalPolicyContext({
      e1: ticket.e1,
      spec: ticket.spec,
      bindingKey: action.binding,
      actionInputs: action.inputs,
      currentResolvedInputs: prepared.resolvedInputs,
      hasCommitment,
      baseCtx: this.context(item),
      isCurrent: () => ticket.isCurrent(),
      onRefreshedState: (key, value) =>
        ticket.commit(() => {
          this.#state = { ...this.#state, [key]: value }
        }),
    })
    if (!refreshed.ok) {
      if (!refreshed.stale) {
        ticket.commit(() => {
          this.#notice = {
            status: 'failure',
            headline: `${binding.label} blocked`,
            guidance: refreshed.reason,
          }
          this.#onChange()
        })
      }
      return { stale: refreshed.stale }
    }
    const pep = enforceSessionApprovalPep({
      spec: ticket.spec,
      bindingKey: action.binding,
      decision: action.approvalDecision,
      resolvedInputs: prepared.resolvedInputs,
      ctx: refreshed.ctx,
      envelope: ticket.envelope,
      nowMs: startedAt,
    })
    if (!pep.allowed) {
      this.#notice = {
        status: 'failure',
        headline: `${binding.label} blocked`,
        guidance: pep.reason,
      }
      this.#onChange()
      return { stale: false }
    }
    const reconcileInputs =
      binding.reconcileBinding?.inputs !== undefined
        ? resolveInputs(binding.reconcileBinding.inputs, refreshed.ctx)
        : undefined
    const intent = compileBindingWriteIntent(binding, prepared.resolvedInputs, {
      preparedPayload: prepared.payload,
    })
    return {
      stale: false,
      unit: createPreparedDispatchUnit({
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
        executionEnvelope: ticket.envelope,
        now: startedAt,
      }),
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
    commitment?: PendingConfirmation['commitment'],
  ): Promise<{
    readonly ok: boolean
    readonly outcomeStatus: JdeOutcomeStatus
    readonly stale: boolean
  }> {
    const prepped = await this.#prepareMutationUnit(
      action,
      binding,
      prepared,
      ticket,
      dispatchedSpecId,
      startedAt,
      item,
      commitment !== undefined,
    )
    const unit = prepped.unit
    if (unit === undefined) {
      return { ok: false, outcomeStatus: 'failure', stale: prepped.stale }
    }
    const currentAuthority = buildMutationCurrentAuthority({
      commitment,
      spec: this.#spec,
      user: e1.user,
      targetIdentity: e1.targetIdentity ?? this.#env.targetIdentity,
      roles: this.#activeRoles,
      branchPlant: ticket.branchPlant,
      binding,
      resolvedInputs: prepared.resolvedInputs,
      payload: prepared.payload,
    })
    const result = await dispatchPreparedMutation<InvokeBindingReplied>({
      unit,
      env: this.#env,
      beforeSend: () => ticket.isCurrent() && this.#entitlementDeniedReason() === undefined,
      offlineMock: isOfflineMockEnterpriseOne(e1),
      send: (attempt) =>
        this.#withCloseGuard(true, async () => {
          const invoked = await invokeMutation(e1, binding, attempt, {
            effectMode: this.#env.effectMode,
            commitment,
            currentAuthority,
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
    recordSessionLiveSnapshotRead(this.#reactiveResourcesPort, {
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
    return trySessionFallbackOfflineSnapshot(this.#reactiveResourcesPort, {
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
    commitment?: PendingConfirmation['commitment'],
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
              commitment,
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
    const title = binding.confirmTitle ?? `Confirm ${binding.label}?`
    const facts = collectConfirmationFacts(prepared.evaluatedPayload.resolvedInputs)
    const commitment = maybeBuildConfirmationCommitment({
      mode: binding.mode,
      spec: this.#spec,
      userId: this.#e1?.user.userId,
      environment: this.#e1?.user.environment,
      targetIdentity: this.#e1?.targetIdentity ?? this.#env.targetIdentity,
      roles: this.#activeRoles,
      fallbackRole: this.#e1?.user.role,
      branchPlant: this.#branchPlant,
      destination: binding.name,
      canonicalPayload: resolveBindingCommitmentPayload(
        binding,
        prepared.evaluatedPayload.resolvedInputs,
        prepared.evaluatedPayload.payload,
      ),
      title,
      facts,
      now: this.#env.now(),
    })
    this.#promptConfirm({
      title,
      message:
        binding.confirmMessage ??
        `Run ${binding.name} in JD Edwards EnterpriseOne as ${this.#e1?.user.userId ?? ''}?`,
      actionLabel: binding.confirmActionLabel ?? binding.label,
      bindingKey: action.binding,
      commitment,
      touches: binding.touches,
      facts,
      confirmToken: prepared.confirmToken,
      run: () => this.#executeCall(action, binding, item, prepared, commitment),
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
    return runSessionScriptAction(this.#scriptsPort, spec, action, remaining, item)
  }

  /** Closes the active UBE PDF preview modal/sheet. */
  dismissPdfPreview(): void {
    if (this.#activePdfPreview === undefined) {
      return
    }
    this.#activePdfPreview = undefined
    this.#onChange()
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

  async #runSingle(
    action: StackAction,
    remaining: readonly StackAction[],
    item?: Record<string, unknown>,
  ): Promise<boolean> {
    const spec = this.#spec
    if (spec === undefined) {
      return false
    }
    if (isShellHostAction(action)) {
      return await runSessionShellHostAction(this.#shellActionsPort, action, item)
    }
    if (isUiStateAction(action)) {
      return runSessionUiStateAction(this.#shellActionsPort, spec, action, item)
    }
    if (isFlowControlAction(action)) {
      return runSessionFlowControlAction(this.#shellActionsPort, action, remaining, item)
    }
    switch (action.type) {
      case 'callOrchestration':
        return this.#runCallAction(spec, action, remaining, item)
      case 'runScript':
        return this.#runScriptAction(spec, action, remaining, item)
      case 'printLabel':
        return runSessionPrintLabelAction(this.#shellActionsPort, spec, action, remaining, item)
      case 'runUbe':
        return runSessionUbeAction(this.#shellActionsPort, action, remaining, item)
      case 'writeTag':
        return runSessionWriteTagAction(this.#shellActionsPort, spec, action, remaining, item)
      case 'runTransaction':
        return this.#runTransactionAction(spec, action, remaining, item)
      case 'freshnessCheck':
        return runSessionFreshnessCheck(this.#shellActionsPort, spec, action, item)
      default:
        return assertNever(action)
    }
  }
}
