import { isCompleteEnvelope } from '@tamesystems/jde-wire'
import type { EnterpriseOne } from '@tamesystems/rondo-host'

import { isOfflineMockEnterpriseOne, isReadOnlyHost } from './effect-realm.ts'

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
import { computeApprovalPayloadHash, findGoverningApprovalPolicy } from './approval-pep.ts'
import { evaluateExpr, readPath, type EvalContext } from './eval.ts'
import { resolveInputs } from './session-helpers.ts'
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
import {
  invokeQuery,
  resolveBindingCommitmentPayload,
  type InvokeBindingReplied,
} from './invoke-binding.ts'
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

function formatCompactScalarEntry(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return value === null || value === undefined ? '' : JSON.stringify(value)
}

function summarizeRecordFact(rec: Readonly<Record<string, unknown>>): string | undefined {
  const parts = Object.entries(rec)
    .map(([k, v]) => {
      const text = formatCompactScalarEntry(v)
      return text !== '' ? `${k}=${text}` : undefined
    })
    .filter((entry): entry is string => entry !== undefined)
  return parts.length > 0 ? `{${parts.join(', ')}}` : undefined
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
    const previews = value
      .map((row) =>
        typeof row === 'object' && row !== null && !Array.isArray(row)
          ? summarizeRecordFact(row as Readonly<Record<string, unknown>>)
          : formatCompactScalarEntry(row),
      )
      .filter((entry): entry is string => entry !== undefined && entry !== '')
    return previews.length > 0
      ? `${value.length} row(s): ${previews.join('; ')}`
      : `${value.length} row(s)`
  }
  if (typeof value === 'object' && value !== null) {
    return summarizeRecordFact(value as Readonly<Record<string, unknown>>)
  }
  return undefined
}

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
  return allFacts
}

export function sameNormalizedRoleList(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  const a = left ?? []
  const b = right ?? []
  return a.length === b.length && a.every((role, idx) => role === b[idx])
}

export function hostAuthorityFingerprint(e1: EnterpriseOne): string {
  const userRoles = [...(e1.user.roles ?? [])]
    .map((r) => r.trim().toUpperCase())
    .filter((r) => r !== '')
    .sort()
    .join(',')
  return [
    e1.user.userId,
    e1.user.environment ?? '',
    e1.user.role ?? '',
    userRoles,
    e1.targetIdentity ?? '',
    isReadOnlyHost(e1) ? 'ro' : 'rw',
    isOfflineMockEnterpriseOne(e1) ? 'mock' : 'live',
  ].join('\0')
}

const ROOT_ORCHESTRATION_CLIENT_SYMBOL = Symbol.for('rondo.rootOrchestrationClient')

export function unwrapRootOrchestrationClient(client: EnterpriseOne['client']): unknown {
  const rec = client as unknown as Record<symbol, unknown>
  return rec[ROOT_ORCHESTRATION_CLIENT_SYMBOL] ?? client
}

export function hasHostAuthoritySnapshotChanged(
  prevFingerprint: string | undefined,
  prevRootClient: unknown,
  nextE1: EnterpriseOne,
  prevRoles: readonly string[] | undefined,
  nextRoles: readonly string[] | undefined,
): boolean {
  if (!sameNormalizedRoleList(prevRoles, nextRoles)) {
    return true
  }
  if (prevFingerprint === undefined) {
    return false
  }
  if (prevRootClient !== unwrapRootOrchestrationClient(nextE1.client)) {
    return true
  }
  return prevFingerprint !== hostAuthorityFingerprint(nextE1)
}

export function hasHostAuthorityChanged(
  prevE1: EnterpriseOne | undefined,
  nextE1: EnterpriseOne,
  prevRoles: readonly string[] | undefined,
  nextRoles: readonly string[] | undefined,
): boolean {
  if (!sameNormalizedRoleList(prevRoles, nextRoles)) {
    return true
  }
  if (prevE1 === undefined) {
    return false
  }
  if (
    unwrapRootOrchestrationClient(prevE1.client) !== unwrapRootOrchestrationClient(nextE1.client)
  ) {
    return true
  }
  return hostAuthorityFingerprint(prevE1) !== hostAuthorityFingerprint(nextE1)
}

export function extractIntentCommitmentPayload(intent: unknown): unknown {
  if (typeof intent !== 'object' || intent === null) {
    return {}
  }
  const rec = intent as Readonly<Record<string, unknown>>
  if ('payload' in rec && rec['payload'] !== undefined) {
    return rec['payload']
  }
  if ('request' in rec && rec['request'] !== undefined) {
    return rec['request']
  }
  return intent
}

export type ReviewedSessionAuthority = Omit<
  EffectCommitmentAuthority,
  'destination' | 'canonicalPayload'
>

export function buildDispatchedEffectCommitmentPair(options: {
  readonly spec: StackSpec
  readonly e1: EnterpriseOne
  readonly fallbackTargetIdentity?: string | undefined
  readonly roles?: readonly string[] | undefined
  readonly branchPlant?: string | undefined
  readonly destination: string
  readonly title: string
  readonly intent: unknown
  readonly now: number
  readonly reviewedCommitment?: EffectCommitment | undefined
  readonly reviewedAuthority?: ReviewedSessionAuthority | undefined
}): {
  readonly commitment: EffectCommitment
  readonly currentAuthority: EffectCommitmentAuthority
} {
  const canonicalPayload = extractIntentCommitmentPayload(options.intent)
  const fallbackRoles = options.e1.user.role ? [options.e1.user.role] : []
  const roles =
    options.roles !== undefined && options.roles.length > 0 ? options.roles : fallbackRoles
  const base = {
    spec: options.spec,
    environment: options.e1.user.environment ?? '',
    targetIdentity: options.e1.targetIdentity ?? options.fallbackTargetIdentity,
    userId: options.e1.user.userId,
    roles,
    branchPlant: options.branchPlant,
    destination: options.destination,
    canonicalPayload,
  }
  const currentAuthority = buildSessionCurrentAuthority(base)
  if (options.reviewedCommitment !== undefined) {
    return { currentAuthority, commitment: options.reviewedCommitment }
  }
  if (options.reviewedAuthority !== undefined) {
    return {
      currentAuthority,
      commitment: buildEffectCommitment({
        ...options.reviewedAuthority,
        destination: options.destination,
        canonicalPayload,
        title: options.title,
        now: options.now,
      }),
    }
  }
  return {
    currentAuthority,
    commitment: buildSessionEffectCommitment({ ...base, title: options.title, now: options.now }),
  }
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

export function buildJasCollaborateNotices(email: boolean, subject: string) {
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

export function buildOpenFastPathNotices(command: string): {
  readonly ok: readonly [string, string]
  readonly fallback: readonly [string, string]
} {
  return {
    ok: [`Opened ${command}`, `Sent Fast Path ${command} to EnterpriseOne.`],
    fallback: [
      `Fast Path preview (${command})`,
      'Fast Path navigation requires the EnterpriseOne JAS host (doFastPath).',
    ],
  }
}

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
      readonly approvalDecision?: 'approve' | 'reject' | undefined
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

function exprReferencesStateKey(expr: BindingExpr, stateKey: string): boolean {
  if (typeof expr === 'string') {
    return expr.includes(`state.${stateKey}`)
  }
  if (typeof expr === 'object' && expr !== null && '$state' in expr) {
    return (expr as { readonly $state?: unknown }).$state === stateKey
  }
  return false
}

function inferDecisionFromResolvedInputs(
  decision: 'approve' | 'reject' | undefined,
  currentResolvedInputs: Readonly<Record<string, unknown>>,
): 'approve' | 'reject' {
  if (decision !== undefined) {
    return decision
  }
  const raw = currentResolvedInputs['Decision'] ?? currentResolvedInputs['decision']
  return typeof raw === 'string' && raw.trim().toUpperCase() === 'REJECT' ? 'reject' : 'approve'
}

function checkPolicyBindingMatchesResolvedInputs(
  policy: NonNullable<StackSpec['approvals']>[string],
  decision: 'approve' | 'reject' | undefined,
  currentResolvedInputs: Readonly<Record<string, unknown>>,
  freshCtx: EvalContext,
): string | undefined {
  const effectiveDecision = inferDecisionFromResolvedInputs(decision, currentResolvedInputs)
  const governingInputs =
    effectiveDecision === 'reject' && policy.rejectInputs !== undefined
      ? policy.rejectInputs
      : policy.approveInputs
  const entries = Object.entries(governingInputs)
  if (entries.length === 0) {
    return undefined
  }
  const freshPolicyInputs = resolveInputs(governingInputs, freshCtx)
  const reasonKey = policy.reasonStateKey?.trim()
  for (const [key, expr] of entries) {
    if (reasonKey !== undefined && reasonKey !== '' && exprReferencesStateKey(expr, reasonKey)) {
      continue
    }
    const expected = freshPolicyInputs[key]
    const submitted = currentResolvedInputs[key]
    if (
      expected === undefined ||
      computeApprovalPayloadHash(expected) !== computeApprovalPayloadHash(submitted)
    ) {
      if (key.toLowerCase() === 'decision') {
        return `Submitted ${key} input contradicts the authoritative "${policy.label}" approval decision; review and retry.`
      }
      return `Submitted inputs for "${policy.label}" do not match the authoritative refreshed approval record (${key}); select and review the exact target record before submitting.`
    }
  }
  return undefined
}

function checkRefreshedApprovalDrift(options: {
  readonly policy: NonNullable<StackSpec['approvals']>[string]
  readonly decision?: 'approve' | 'reject' | undefined
  readonly actionInputs: Readonly<Record<string, BindingExpr>> | undefined
  readonly currentResolvedInputs: Readonly<Record<string, unknown>>
  readonly hasCommitment: boolean
  readonly baseCtx: EvalContext
  readonly freshCtx: EvalContext
}): string | undefined {
  const {
    policy,
    decision,
    actionInputs,
    currentResolvedInputs,
    hasCommitment,
    baseCtx,
    freshCtx,
  } = options
  if (actionInputs !== undefined) {
    const freshInputs = resolveInputs(actionInputs, freshCtx)
    if (
      computeApprovalPayloadHash(freshInputs) !== computeApprovalPayloadHash(currentResolvedInputs)
    ) {
      return `Authoritative approval record changed in JD Edwards since review; re-review before submitting "${policy.label}".`
    }
  }
  const bindingErr = checkPolicyBindingMatchesResolvedInputs(
    policy,
    decision,
    currentResolvedInputs,
    freshCtx,
  )
  if (bindingErr !== undefined) {
    return bindingErr
  }
  if (!hasCommitment) {
    return undefined
  }
  const prevReq =
    policy.requesterExpr !== undefined ? evaluateExpr(policy.requesterExpr, baseCtx) : undefined
  const freshReq =
    policy.requesterExpr !== undefined ? evaluateExpr(policy.requesterExpr, freshCtx) : undefined
  const prevFacts = { amount: evaluateExpr(policy.amountExpr, baseCtx), requester: prevReq }
  const freshFacts = { amount: evaluateExpr(policy.amountExpr, freshCtx), requester: freshReq }
  return computeApprovalPayloadHash(prevFacts) !== computeApprovalPayloadHash(freshFacts)
    ? `Approval amount or requester changed in JD Edwards after confirmation; re-confirm before submitting "${policy.label}".`
    : undefined
}

/**
 * Authoritative dispatch-time refresh for approval policies declaring `refreshBeforeDecision`.
 * Executes the live query right before PEP evaluation so mutable session state cannot spoof
 * amounts/requesters or bypass freshness when calling a governed mutation from any caller.
 */
export async function refreshApprovalPolicyContext(options: {
  readonly e1: EnterpriseOne
  readonly spec: StackSpec
  readonly bindingKey: string
  readonly decision?: 'approve' | 'reject' | undefined
  readonly actionInputs: Readonly<Record<string, BindingExpr>> | undefined
  readonly currentResolvedInputs: Readonly<Record<string, unknown>>
  readonly hasCommitment: boolean
  readonly baseCtx: EvalContext
  readonly isCurrent: () => boolean
  readonly onRefreshedState: (targetStateKey: string, value: unknown) => void
}): Promise<
  | { readonly ok: true; readonly ctx: EvalContext }
  | { readonly ok: false; readonly reason: string; readonly stale: boolean }
> {
  const governed = findGoverningApprovalPolicy(options.spec, options.bindingKey)
  const refresh = governed?.policy.refreshBeforeDecision
  if (governed === undefined || refresh === undefined) {
    return { ok: true, ctx: options.baseCtx }
  }
  const refreshBinding = options.spec.orchestrations[refresh.binding]
  if (refreshBinding?.mode !== 'query') {
    return {
      ok: false,
      reason: `Approval policy "${governed.policy.label}" requires authoritative refresh query "${refresh.binding}", which is unavailable.`,
      stale: false,
    }
  }
  const read = await invokeQuery(
    options.e1,
    refreshBinding,
    resolveInputs(refresh.inputs ?? {}, options.baseCtx),
  )
  if (!options.isCurrent()) {
    return { ok: false, reason: 'Session changed while refreshing approval facts.', stale: true }
  }
  if (read.kind === 'thrown' || read.outcome.status !== 'success') {
    return {
      ok: false,
      reason: `Could not verify fresh approval facts from JD Edwards before dispatching "${governed.policy.label}"; nothing was sent.`,
      stale: false,
    }
  }
  const freshValue = refreshBinding.resultPath
    ? readPath(read.reply, refreshBinding.resultPath)
    : read.reply
  options.onRefreshedState(refresh.targetStateKey, freshValue)
  const freshCtx: EvalContext = {
    ...options.baseCtx,
    state: { ...options.baseCtx.state, [refresh.targetStateKey]: freshValue },
  }
  const driftErr = checkRefreshedApprovalDrift({
    policy: governed.policy,
    decision: options.decision,
    actionInputs: options.actionInputs,
    currentResolvedInputs: options.currentResolvedInputs,
    hasCommitment: options.hasCommitment,
    baseCtx: options.baseCtx,
    freshCtx,
  })
  return driftErr !== undefined
    ? { ok: false, reason: driftErr, stale: false }
    : { ok: true, ctx: freshCtx }
}
