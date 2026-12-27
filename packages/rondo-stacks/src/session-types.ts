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
import {
  buildEffectCommitment,
  computeRoleSetHash,
  computeSpecDigest,
  type EffectCommitment,
  type EffectCommitmentAuthority,
} from './effect-commitment.ts'
import type { SessionExecutionEnvelope } from './execution-envelope.ts'
import type { HostOperatingContext } from './host-controller.ts'
import type { TagQualityFault, TagSnapshot } from './ignition-tags.ts'
import { resolveBindingCommitmentPayload, type InvokeBindingReplied } from './invoke-binding.ts'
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
  type StackAction,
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

export function buildBlockedShellHostFeedback(
  effectMode: string,
  label: string,
  guidance: string,
): {
  readonly activity: Omit<ActivityLogEntry, 'id' | 'timestamp'>
  readonly notice: ExecutionNotice
} {
  return {
    activity: {
      orchestration: `shell:${label}`,
      label,
      mode: 'app',
      status: 'failure',
      durationMs: 0,
      message: guidance,
      inputsSummary: `(blocked: ${effectMode} mode)`,
    },
    notice: {
      status: 'failure',
      headline: effectMode === 'preview' ? `${label} — Blocked (simulated)` : `${label} blocked`,
      guidance,
    },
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
  readonly commitment?: EffectCommitment | undefined
  readonly touches?: BindingTouchesSpec | undefined
  readonly facts?: readonly PendingConfirmationFact[] | undefined
  readonly onConfirm: () => void
}

export function buildMutationCurrentAuthority(options: {
  readonly commitment: EffectCommitment | undefined
  readonly spec: StackSpec | undefined
  readonly user: {
    readonly userId: string
    readonly environment?: string | undefined
    readonly role?: string | undefined
  }
  readonly targetIdentity?: string | undefined
  readonly roles: readonly string[] | undefined
  readonly branchPlant: string | undefined
  readonly binding: MutationBinding
  readonly resolvedInputs: Readonly<Record<string, unknown>>
  readonly payload: unknown
}): EffectCommitmentAuthority | undefined {
  if (options.commitment === undefined || options.spec === undefined) {
    return undefined
  }
  const canonicalPayload = resolveBindingCommitmentPayload(
    options.binding,
    options.resolvedInputs,
    options.payload,
  )
  return buildSessionCurrentAuthority({
    spec: options.spec,
    environment: options.user.environment ?? '',
    targetIdentity: options.targetIdentity,
    userId: options.user.userId,
    roles: options.roles ?? (options.user.role ? [options.user.role] : []),
    branchPlant: options.branchPlant,
    destination: options.binding.name,
    canonicalPayload,
  })
}

export function buildSessionCurrentAuthority(options: {
  readonly spec: StackSpec
  readonly environment: string
  readonly targetIdentity?: string | undefined
  readonly userId: string
  readonly roles?: readonly string[] | undefined
  readonly branchPlant?: string | undefined
  readonly destination: string
  readonly canonicalPayload: unknown
}): EffectCommitmentAuthority {
  return {
    origin:
      typeof globalThis.location?.origin === 'string' && globalThis.location.origin !== ''
        ? globalThis.location.origin
        : 'same-origin',
    environment: options.environment,
    ...(options.targetIdentity !== undefined ? { targetIdentity: options.targetIdentity } : {}),
    userId: options.userId,
    roleSetHash: computeRoleSetHash(options.roles),
    branchPlant: options.branchPlant ?? '',
    specDigest: computeSpecDigest(options.spec),
    destination: options.destination,
    canonicalPayload: options.canonicalPayload,
  }
}

function summarizeConfirmationFactValue(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed !== '' ? trimmed : undefined
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  if (Array.isArray(value)) {
    return `${value.length} row(s)`
  }
  if (typeof value === 'object' && value !== null) {
    const keys = Object.keys(value as Record<string, unknown>)
    return keys.length > 0
      ? `{${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', …' : ''}}`
      : undefined
  }
  return undefined
}

const MAX_DISPLAYED_CONFIRMATION_FACTS = 12

export function collectConfirmationFacts(
  resolvedInputs: Readonly<Record<string, unknown>>,
): readonly PendingConfirmationFact[] {
  const allFacts: PendingConfirmationFact[] = []
  for (const [key, value] of Object.entries(resolvedInputs)) {
    const summary = summarizeConfirmationFactValue(value)
    if (summary !== undefined) {
      allFacts.push({ key, value: summary })
    }
  }
  if (allFacts.length <= MAX_DISPLAYED_CONFIRMATION_FACTS) {
    return allFacts
  }
  const omitted = allFacts.length - (MAX_DISPLAYED_CONFIRMATION_FACTS - 1)
  return [
    ...allFacts.slice(0, MAX_DISPLAYED_CONFIRMATION_FACTS - 1),
    { key: 'Additional inputs', value: `+${omitted} more field(s)` },
  ]
}

export function maybeBuildConfirmationCommitment(options: {
  readonly mode: 'query' | 'mutation'
  readonly spec: StackSpec | undefined
  readonly userId: string | undefined
  readonly environment: string | undefined
  readonly targetIdentity?: string | undefined
  readonly roles: readonly string[] | undefined
  readonly fallbackRole: string | undefined
  readonly branchPlant: string | undefined
  readonly destination: string
  readonly canonicalPayload: unknown
  readonly title: string
  readonly facts: readonly PendingConfirmationFact[]
  readonly now: number
}): EffectCommitment | undefined {
  if (options.mode !== 'mutation' || options.spec === undefined || options.userId === undefined) {
    return undefined
  }
  return buildSessionEffectCommitment({
    spec: options.spec,
    environment: options.environment ?? '',
    targetIdentity: options.targetIdentity,
    userId: options.userId,
    roles: options.roles ?? (options.fallbackRole ? [options.fallbackRole] : []),
    branchPlant: options.branchPlant,
    destination: options.destination,
    canonicalPayload: options.canonicalPayload,
    title: options.title,
    facts: options.facts,
    now: options.now,
  })
}

export function buildSessionEffectCommitment(options: {
  readonly spec: StackSpec
  readonly environment: string
  readonly targetIdentity?: string | undefined
  readonly userId: string
  readonly roles?: readonly string[] | undefined
  readonly branchPlant?: string | undefined
  readonly destination: string
  readonly canonicalPayload: unknown
  readonly title: string
  readonly facts?: readonly PendingConfirmationFact[] | undefined
  readonly now?: number | undefined
}): EffectCommitment {
  const authority = buildSessionCurrentAuthority(options)
  return buildEffectCommitment({
    ...authority,
    title: options.title,
    facts: options.facts,
    now: options.now,
  })
}

export type ActionRunOutcome = 'completed' | 'halted' | 'suspended'

export function buildOpenE1UbeNotices(
  ubeId: string,
  target: string,
  hasHost: boolean,
): { readonly ok: readonly [string, string]; readonly fallback: readonly [string, string] } {
  return {
    ok: [`Requested ${ubeId}`, `Requested ${target} in EnterpriseOne.`],
    fallback: hasHost
      ? [
          `Could not confirm launch of ${ubeId}`,
          `EnterpriseOne did not confirm launching ${target}. Check Submitted Jobs (WSJ) before launching again.`,
        ]
      : [
          `EnterpriseOne UBE preview (${ubeId})`,
          `${target} requires the EnterpriseOne JAS host (runE1UBE) to launch.`,
        ],
  }
}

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

export function isUiStateAction(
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

export function isFlowControlAction(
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
