import type { EnterpriseOne, ResourceCache } from '@tamesystems/rondo-host'

import type { BulkLedgerRecord, MutationCheckpoint, StackRuntimeEnv } from './bulk-recovery.ts'
import type { EvalContext } from './eval.ts'
import type { TagQualityFault, TagSnapshot } from './ignition-tags.ts'
import type { JournalRunRecord } from './mutation-journal.ts'
import type { OfflineQueueEntry } from './offline-queue.ts'
import type { SessionControlEvent } from './session-fsm.ts'
import type { StackAction, StackSpec, TableBulkActionSpec } from './spec.ts'
import type {
  ActionRunOutcome,
  ActivityLogEntry,
  BulkRunProgress,
  BulkRunSummary,
  ExecutionNotice,
} from './stack-session.ts'

// Narrow internal host port shared by StackSession's domain controllers (`session-ube`,
// `session-attachments`, `session-transactions`, `session-bulk`). Keeps every controller
// pure and decoupled from private class fields while preserving StackSession's public API.

export interface MutationGateOptions {
  readonly label: string
  readonly orchestration: string
  readonly mode: 'query' | 'mutation' | 'script'
  readonly inputsSummary?: string | undefined
  readonly tagFaults?: readonly TagQualityFault[] | undefined
  /** True when the transaction starts with a live `freshness` step that verifies snapshot state before posting. */
  readonly allowSnapshotFreshnessStep?: boolean | undefined
}

export interface ConfirmPromptRequest {
  readonly title: string
  readonly message: string
  readonly actionLabel: string
  readonly run: () => Promise<boolean | void>
  readonly remaining?: readonly StackAction[] | undefined
  readonly item?: Record<string, unknown> | undefined
}

export interface SessionControllerHost {
  readonly env: StackRuntimeEnv
  readonly resourceCache: ResourceCache
  readonly previewBlobUrls: Map<string, string>
  readonly isDisposed: () => boolean
  readonly getSpec: () => StackSpec | undefined
  readonly getActiveSpecId: () => string
  readonly getActiveHostIdentity: () => string
  readonly getEnterpriseOne: () => EnterpriseOne | undefined
  readonly getState: () => Readonly<Record<string, unknown>>
  readonly setStateRecord: (next: Record<string, unknown>) => void
  readonly getRunSeq: () => number
  readonly nextRunSeq: () => number
  readonly nextActivitySeq: () => number
  readonly nextTxSeq: () => number
  readonly setBusy: (busy: boolean) => void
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
  readonly transitionPhase: (event: SessionControlEvent) => void
  readonly preflightMutationGate: (options: MutationGateOptions) => boolean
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
}
