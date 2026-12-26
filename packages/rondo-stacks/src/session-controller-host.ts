import type { EnterpriseOne, ResourceCache } from '@tamesystems/rondo-host'

import type { BulkLedgerRecord, MutationCheckpoint, StackRuntimeEnv } from './bulk-recovery.ts'
import type { EvalContext } from './eval.ts'
import type { SessionExecutionEnvelope } from './execution-envelope.ts'
import type { TagQualityFault, TagSnapshot } from './ignition-tags.ts'
import type { JournalRunRecord } from './mutation-journal.ts'
import type { OfflineQueueEntry } from './offline-queue.ts'
import type { EffectScope } from './scope-key.ts'
import type { PreparedActionEnvelope } from './session-dispatch-gate.ts'
import type {
  BindingTouchesSpec,
  OrchestrationBinding,
  StackAction,
  StackSpec,
  TableBulkActionSpec,
} from './spec.ts'
import type {
  ActionRunOutcome,
  ActivityLogEntry,
  BulkRunProgress,
  BulkRunSummary,
  ExecutionNotice,
  PendingConfirmationFact,
} from './stack-session.ts'

// Narrow internal host port shared by StackSession's domain controllers (`session-ube`,
// `session-attachments`, `session-transactions`, `session-bulk`). Keeps every controller
// pure and decoupled from private class fields while preserving StackSession's public API.

export interface MutationGateOptions {
  readonly label: string
  readonly orchestration: string
  readonly mode: ActivityLogEntry['mode']
  readonly inputsSummary?: string | undefined
  readonly tagFaults?: readonly TagQualityFault[] | undefined
  /** True when the transaction starts with a live `freshness` step that verifies snapshot state before posting. */
  readonly allowSnapshotFreshnessStep?: boolean | undefined
}

export interface ConfirmPromptRequest {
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
}

export type SessionWorkKind = 'work' | 'bulk' | 'reconcile'

/**
 * Structured work ticket minted by `StackSession.#runWork` after `tryTransitionSessionFsm`
 * accepts `START_WORK` / `START_BULK` (or serialized `'reconcile'` work). Guarantees `FINISH_*`
 * (or `REQUIRE_RECONCILE` / `ACK_RECONCILE`) in `finally` and gates all post-await state commits
 * against disposal, spec switches, and superseded runs.
 */
export interface SessionWorkTicket {
  readonly kind: SessionWorkKind
  readonly epoch: number
  readonly runSeq: number
  /** Active stack ID captured synchronously BEFORE the first `await`. */
  readonly scopeId: string
  /** Active branch/plant captured synchronously BEFORE the first `await`. */
  readonly branchPlant?: string | undefined
  /** Canonical `{ stackId, branchPlant }` effect scope captured synchronously BEFORE the first `await`. */
  readonly effectScope?: EffectScope | undefined
  /** Canonical execution envelope (user, env, branch, host targetIdentity, stack, specVersion) captured synchronously BEFORE the first `await`. */
  readonly envelope: SessionExecutionEnvelope
  /** Active StackSpec captured synchronously BEFORE the first `await`. */
  readonly spec: StackSpec
  /** Active EnterpriseOne client captured synchronously BEFORE the first `await`. */
  readonly e1: EnterpriseOne
  /** True iff the session is still undisposed and at the same `#sessionEpoch` and `#runSeq`. */
  isCurrent(): boolean
  /** Applies `fn()` strictly when `isCurrent()` holds, returning `undefined` if stale/disposed. */
  commit<T>(fn: () => T): T | undefined
  /** Transitions the FSM to `REQUIRE_RECONCILE` instead of `FINISH_*` when this work exits. */
  requireReconcile(): void
}

export interface RunWorkOptions<T> {
  /** Defaults to `true` (bumping `#runSeq`); set `false` for non-superseding pagination/read loads. */
  readonly advanceRunSeq?: boolean | undefined
  /** Invoked synchronously if `tryTransitionSessionFsm` rejects starting work in the current phase. */
  readonly onRejected?: (() => T) | undefined
}

export interface SessionControllerHost {
  readonly env: StackRuntimeEnv
  readonly resourceCache: ResourceCache
  readonly previewBlobUrls: Map<string, string>
  readonly isDisposed: () => boolean
  readonly getSpec: () => StackSpec | undefined
  readonly getActiveSpecId: () => string
  readonly getActiveBranchPlant?: (() => string | undefined) | undefined
  readonly getActiveEffectScope?: (() => EffectScope | undefined) | undefined
  readonly getActiveEnvelope: () => SessionExecutionEnvelope | undefined
  readonly getEnterpriseOne: () => EnterpriseOne | undefined
  readonly getState: () => Readonly<Record<string, unknown>>
  readonly setStateRecord: (next: Record<string, unknown>) => void
  readonly nextActivitySeq: () => number
  readonly nextTxSeq: () => number
  readonly runWork: <T>(
    kind: SessionWorkKind,
    fn: (ticket: SessionWorkTicket) => Promise<T>,
    options?: RunWorkOptions<T>,
  ) => Promise<T | undefined>
  readonly getNotice: () => ExecutionNotice | undefined
  readonly setNotice: (notice: ExecutionNotice | undefined) => void
  readonly setLastResponse: (reply: unknown) => void
  readonly getJournalRuns: () => readonly JournalRunRecord[]
  readonly setJournalRuns: (runs: readonly JournalRunRecord[]) => void
  readonly getOfflineQueue: () => readonly OfflineQueueEntry[]
  readonly setOfflineQueue: (entries: readonly OfflineQueueEntry[]) => void
  readonly getBulkSummary: () => BulkRunSummary | undefined
  readonly setBulkSummary: (summary: BulkRunSummary | undefined) => void
  readonly setBulkProgress: (progress: BulkRunProgress | undefined) => void
  readonly setRecoveredBulk: (ledger: BulkLedgerRecord | undefined) => void
  readonly setPendingReconcile: (checkpoint: MutationCheckpoint | undefined) => void
  readonly getTagSnapshot: () => TagSnapshot
  readonly context: (item?: Record<string, unknown>) => EvalContext
  readonly notify: () => void
  readonly revokePreviewBlobUrl: (stateKey: string) => void
  readonly recordActivity: (entry: Omit<ActivityLogEntry, 'id' | 'timestamp'>) => void
  readonly preflightMutationGate: (options: MutationGateOptions) => boolean
  readonly awaitHydration: () => Promise<void>
  readonly prepareAction?: <T>(k: string, p: T, t?: string) => PreparedActionEnvelope<T> | undefined
  readonly isPreparedEnvelopeFresh?: (p: PreparedActionEnvelope<unknown>) => boolean
  readonly clearOfflineSnapshotGuard: () => void
  readonly blockIfBulkGridInvalid: (
    spec: StackSpec,
    bulk: TableBulkActionSpec,
    rows: readonly Readonly<Record<string, unknown>>[],
  ) => boolean
  readonly withCloseGuard: <T>(active: boolean, task: () => Promise<T>) => Promise<T>
  readonly promptConfirm: (request: ConfirmPromptRequest) => void
  readonly invalidateResources: (resourceIds?: readonly string[]) => void
  readonly runActions: (
    actions: readonly StackAction[],
    item?: Record<string, unknown>,
  ) => Promise<ActionRunOutcome>
  readonly executeCallAction: (
    action: Extract<StackAction, { type: 'callOrchestration' }>,
    binding: OrchestrationBinding,
    item?: Record<string, unknown>,
  ) => Promise<boolean>
}
