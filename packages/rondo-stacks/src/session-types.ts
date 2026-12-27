import { isCompleteEnvelope } from '@tamesystems/jde-wire'

import type {
  BulkLedgerRecord,
  BulkRecoveryVerdict,
  BulkRowOutcome,
  MutationCheckpoint,
  MutationCheckpointToken,
  MutationReconcileVerdict,
} from './bulk-recovery.ts'
import type { JdeOutcomeStatus } from './classify.ts'
import {
  evaluateReconcileEvidence,
  isTruncatedJdeReply,
  type CompareRowDiff,
  type ReconcileEvidenceVerdict,
} from './compare.ts'
import { readPath } from './eval.ts'
import type { SessionExecutionEnvelope } from './execution-envelope.ts'
import type { HostOperatingContext } from './host-controller.ts'
import type { TagQualityFault, TagSnapshot } from './ignition-tags.ts'
import type { InvokeBindingReplied } from './invoke-binding.ts'
import type {
  PublishStackOptions,
  RollbackStackOptions,
  StackCatalogConfig,
} from './jde-catalog.ts'
import type { JournalRunRecord } from './mutation-journal.ts'
import type { OfflineQueueEntry } from './offline-queue.ts'
import type { PreparedDispatchUnit } from './prepared-dispatch.ts'
import type { ActiveReadSnapshot } from './read-snapshot-store.ts'
import type { EffectScope } from './scope-key.ts'
import type { SessionControlPhase } from './session-fsm.ts'
import {
  hasNonEmptyScopedInputs,
  hasScopedReadbackMatch,
  type BindingExpr,
  type BindingTouchesSpec,
  type MutationBinding,
  type QueryBinding,
  type StackSpec,
  type TableBulkActionSpec,
} from './spec.ts'
import type { StackDraftRecord } from './draft-store.ts'

// GC-16.3: Pure session types and readback/verdict helpers extracted from `stack-session.ts`.

export function matchesReadback(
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

export function countRenderedRows(rows: unknown): number | undefined {
  if (!Array.isArray(rows)) {
    return undefined
  }
  const length = (rows as readonly unknown[]).length
  return length > 0 ? length : undefined
}

export class ReactiveQueryFailureError extends Error {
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

export function isValidReconcileVerdict(value: unknown): value is MutationReconcileVerdict {
  return typeof value === 'string' && VALID_RECONCILE_VERDICTS.has(value)
}

export interface SessionEpochTicket {
  readonly epoch: number
  readonly scope: EffectScope | undefined
  readonly stateRevision: number
  readonly spec: StackSpec | undefined
  isCurrent(): boolean
  isCurrentScope(): boolean
  commit<T>(fn: () => T): T | undefined
  commitInScope<T>(fn: () => T): T | undefined
}

export const INITIAL_RECONCILE_CHECK: ReconcileCheckState = { phase: 'unchecked' }
