import {
  freezeCanonicalJson,
  runDurableEffect,
  type DispatchResult,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { assertNever, isAisSessionExpiredError } from '@tamesystems/rondo-host'

import { decideApproval } from './approval-decision.ts'
import { enforceSessionApprovalPep, findGoverningApprovalPolicy } from './approval-pep.ts'
import {
  holdStackBulkLock,
  readBulkLedgerAsync,
  type BulkLedgerRecord,
  type BulkRowOutcome,
  type StackRuntimeEnv,
} from './bulk-recovery.ts'
import { isThrownNotSentRejection, type JdeOutcomeStatus } from './classify.ts'
import { acquireDurableScopeAdmissionLock } from './durable-domain.ts'
import { evaluateExpr } from './eval.ts'
import {
  EXECUTION_ENVELOPE_SCHEMA_VERSION,
  type SessionExecutionEnvelope,
} from './execution-envelope.ts'
import { buildRowIdentityKey, canonicalKeyScalar } from './identity-key.ts'
import { findBadQualityTagsForCall } from './ignition-tags.ts'
import {
  bindingResultToDispatchResult,
  compileBindingWriteIntent,
  invokeMutation,
  invokeQuery,
  type InvokeBindingReplied,
} from './invoke-binding.ts'
import {
  bulkLedgerDestinationScopeKey,
  bulkLedgerScopeKey,
  createStackMutationJournalStore,
  createUniqueToken,
  deleteJournalIndexRecord,
  findBlockingScopeClaimAsync,
  getJournalIndexRecord,
  journalRecordToBulkLedger,
  listJournalIndexRecords,
  putJournalIndexRecord,
  type BulkLedgerPayload,
} from './mutation-checkpoint-journal.ts'
import { buildOrchestrationPayload } from './payload.ts'
import { effectScopeKey, type EffectScope, type EffectScopeInput } from './scope-key.ts'
import type { SessionControllerHost, SessionWorkTicket } from './session-controller-host.ts'
import { createConfirmToken, type PreparedActionEnvelope } from './session-dispatch-gate.ts'
import {
  buildBulkConfirmPrompt,
  formatBulkSuccessGuidance,
  resolveInputs,
  summarizeInputs,
  type CallAction,
} from './session-helpers.ts'
import {
  buildDispatchedEffectCommitmentPair,
  buildSessionEffectCommitment,
  collectConfirmationFacts,
  extractIntentCommitmentPayload,
} from './session-types.ts'
import type { EffectCommitment } from './effect-commitment.ts'
import type {
  MutationBinding,
  OrchestrationBinding,
  QueryBinding,
  TableBulkActionSpec,
} from './spec.ts'
import type { ExecutionNotice } from './stack-session.ts'

// Internal Web Lock + `@tamesystems/durable-effects` guarded bulk batch execution,
// interrupted-ledger recovery, and retry controller.

type BulkRowDispatchOutcome =
  | {
      readonly kind: 'confirmed'
      readonly message: string
      readonly staleView: boolean
    }
  | {
      readonly kind: 'rejected'
      readonly message: string
      readonly notSent: boolean
      readonly authExpired?: boolean | undefined
      readonly staleView: boolean
    }
  | {
      readonly kind: 'uncertain'
      readonly message: string
      readonly ledger: BulkLedgerRecord
      readonly staleView: boolean
    }
  | {
      readonly kind: 'blocked'
      readonly message: string
    }

type PreparedBulkRow = NonNullable<ReturnType<typeof prepBulk>>['evaluatedPayload'][number]

async function dispatchQueryBulkRow(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  binding: QueryBinding,
  row: PreparedBulkRow,
  ticket: SessionWorkTicket,
): Promise<BulkRowDispatchOutcome> {
  const e1 = ticket.e1
  if (!ticket.isCurrent() || e1 === undefined) {
    return {
      kind: 'rejected',
      message: 'Session changed before sending.',
      notSent: true,
      staleView: true,
    }
  }
  const { resolvedInputs, payload } = row
  const startedAt = host.env.now()
  const invoked = await invokeQuery(e1, binding, resolvedInputs, { preparedPayload: payload })
  const staleView = !ticket.isCurrent()
  if (invoked.kind === 'replied') {
    ticket.commit(() => {
      host.setLastResponse(invoked.reply)
      host.recordActivity({
        orchestration: binding.name,
        label: bulk.label,
        mode: binding.mode,
        status: invoked.outcome.status,
        durationMs: Math.max(0, host.env.now() - startedAt),
        message: invoked.outcome.message,
        inputsSummary: summarizeInputs(resolvedInputs),
      })
    })
    if (invoked.outcome.status === 'success') {
      return {
        kind: 'confirmed',
        message: invoked.outcome.message,
        staleView,
      }
    }
    return {
      kind: 'rejected',
      message: invoked.outcome.message,
      notSent: false,
      staleView,
    }
  }
  ticket.commit(() => {
    host.recordActivity({
      orchestration: binding.name,
      label: bulk.label,
      mode: binding.mode,
      status: invoked.thrown.status,
      durationMs: Math.max(0, host.env.now() - startedAt),
      message: invoked.thrown.message,
      inputsSummary: summarizeInputs(resolvedInputs),
    })
  })
  return {
    kind: 'rejected',
    message: invoked.thrown.message,
    notSent: false,
    staleView,
  }
}

function effectOutcomeToActivityStatus(
  outcome: 'confirmed' | 'rejected' | 'uncertain',
): JdeOutcomeStatus {
  if (outcome === 'confirmed') {
    return 'success'
  }
  if (outcome === 'rejected') {
    return 'failure'
  }
  return 'unknown'
}

function projectDurableBulkEffectResult(options: {
  readonly specId: string
  readonly ledgerPayload: BulkLedgerPayload
  readonly effectResult: Awaited<ReturnType<typeof runDurableEffect<BulkLedgerPayload, unknown>>>
  readonly staleView: boolean
  readonly now: number
}): BulkRowDispatchOutcome {
  const { specId, ledgerPayload, effectResult, staleView, now } = options
  if (effectResult.outcome === 'confirmed') {
    return {
      kind: 'confirmed',
      message: effectResult.message ?? 'OK',
      staleView,
    }
  }
  if (effectResult.outcome === 'rejected') {
    const notSent = effectResult.dispatch === 'not-sent'
    return {
      kind: 'rejected',
      message: effectResult.message ?? 'EnterpriseOne rejected this row.',
      notSent,
      authExpired: notSent && isAisSessionExpiredError(effectResult.error),
      staleView,
    }
  }
  const message = effectResult.message ?? 'EnterpriseOne did not confirm this row.'
  const ledger: BulkLedgerRecord = journalRecordToBulkLedger(specId, effectResult.record) ?? {
    ...ledgerPayload,
    scopeKey: effectResult.record.scopeKey,
    attemptId: effectResult.record.attemptId,
    revision: effectResult.record.revision,
    status: 'uncertain',
    message,
    updatedAt: now,
  }
  return { kind: 'uncertain', message, ledger, staleView }
}

function deriveBulkRowIdentity(
  bulk: TableBulkActionSpec,
  row: Readonly<Record<string, unknown>>,
  resolvedInputs: Readonly<Record<string, unknown>>,
  rowIndex: number,
):
  | { readonly ok: true; readonly rowKey: string }
  | { readonly ok: false; readonly message: string } {
  if (bulk.rowKeyFields !== undefined && bulk.rowKeyFields.length > 0) {
    const strictKey = buildRowIdentityKey(row, bulk.rowKeyFields)
    if (strictKey === undefined) {
      return {
        ok: false,
        message: `Row ${rowIndex + 1} is missing required business key field(s) (${bulk.rowKeyFields.join(', ')}).`,
      }
    }
    return { ok: true, rowKey: strictKey }
  }
  const inputKeys = Object.keys(resolvedInputs)
    .filter((k) => canonicalKeyScalar(resolvedInputs[k]) !== undefined)
    .sort()
  if (inputKeys.length > 0) {
    const key = buildRowIdentityKey(resolvedInputs, inputKeys)
    if (key !== undefined) {
      return { ok: true, rowKey: key }
    }
  }
  const rowKeys = Object.keys(row)
    .filter((k) => canonicalKeyScalar(row[k]) !== undefined)
    .sort()
  if (rowKeys.length > 0) {
    const key = buildRowIdentityKey(row, rowKeys)
    if (key !== undefined) {
      return { ok: true, rowKey: key }
    }
  }
  return { ok: true, rowKey: `row#${rowIndex + 1}` }
}

function resolveBulkRowRequester(
  bulk: TableBulkActionSpec,
  rowCtx: ReturnType<SessionControllerHost['context']>,
  resolvedInputs: Readonly<Record<string, unknown>>,
  rowData: Readonly<Record<string, unknown>>,
): string | undefined {
  const candidates: readonly unknown[] =
    bulk.approvalRequesterExpr !== undefined
      ? [evaluateExpr(bulk.approvalRequesterExpr, rowCtx)]
      : [
          resolvedInputs['requesterUserId'],
          resolvedInputs['RequesterUserId'],
          resolvedInputs['F0411_TORG'],
          resolvedInputs['TORG'],
          rowData['requesterUserId'],
          rowData['RequesterUserId'],
          rowData['F0411_TORG'],
          rowData['TORG'],
          rowData['SUBMITTED_BY'],
        ]
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      return candidate.trim()
    }
  }
  return undefined
}

function enforceBulkRowApprovalPep(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  executionEnvelope: SessionExecutionEnvelope | undefined,
  bulk: TableBulkActionSpec,
  resolvedInputs: Readonly<Record<string, unknown>>,
  rowData: Record<string, unknown>,
): string | undefined {
  const pepSpec = ticket.spec ?? host.getSpec()
  if (pepSpec === undefined) {
    return 'Session spec is unavailable; bulk row refused.'
  }
  const governed = findGoverningApprovalPolicy(pepSpec, bulk.binding, bulk.approvalPolicyId)
  if (governed === undefined) {
    return undefined
  }
  if (executionEnvelope === undefined) {
    return `Approval policy "${governed.policyId}" requires an active execution envelope; bulk row refused.`
  }
  const rowCtx = host.context(rowData)
  const amountOverride =
    bulk.approvalAmountExpr !== undefined
      ? evaluateExpr(bulk.approvalAmountExpr, rowCtx)
      : undefined
  const rowRequester = resolveBulkRowRequester(bulk, rowCtx, resolvedInputs, rowData)
  const pep = enforceSessionApprovalPep({
    spec: pepSpec,
    bindingKey: bulk.binding,
    resolvedInputs,
    ctx: rowCtx,
    envelope: executionEnvelope,
    policyId: bulk.approvalPolicyId,
    ...(bulk.approvalAmountExpr !== undefined ? { amountOverride } : {}),
    requesterOverride: { value: rowRequester },
    nowMs: host.env.now(),
  })
  return pep.allowed ? undefined : pep.reason
}

async function runAdmittedBulkRowEffect(options: {
  readonly host: SessionControllerHost
  readonly store: JournalStore
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly scopeKey: string
  readonly ledgerPayload: BulkLedgerPayload
  readonly e1: NonNullable<ReturnType<SessionControllerHost['getEnterpriseOne']>>
  readonly binding: MutationBinding
  readonly ticket: SessionWorkTicket
  readonly reviewedCommitment?: EffectCommitment | undefined
}): Promise<
  | { readonly blocked: true; readonly message: string }
  | {
      readonly blocked: false
      readonly effectResult: Awaited<
        ReturnType<typeof runDurableEffect<BulkLedgerPayload, InvokeBindingReplied>>
      >
      readonly capturedReply: unknown
      readonly hasReply: boolean
    }
> {
  const {
    host,
    store,
    specId,
    branchPlant,
    scopeKey,
    ledgerPayload,
    e1,
    binding,
    ticket,
    reviewedCommitment,
  } = options
  const effectScope = { stackId: specId, branchPlant }
  const admissionLease = await acquireDurableScopeAdmissionLock(store, host.env, effectScope)
  let leaseReleased = false
  const releaseAdmission = () => {
    if (!leaseReleased) {
      leaseReleased = true
      admissionLease.release()
    }
  }
  let capturedReply: unknown
  let hasReply = false
  try {
    const crossBlocking = await findBlockingScopeClaimAsync(store, effectScope, scopeKey, {
      environment: ticket.envelope.environment,
      targetIdentity: ticket.envelope.targetIdentity,
    })
    if (crossBlocking !== undefined) {
      releaseAdmission()
      return {
        blocked: true,
        message: `Another tab or earlier action has an unresolved ${crossBlocking.status} claim ("${crossBlocking.scopeKey}") in this Stack. Refresh and reconcile before continuing.`,
      }
    }
    const effectResult = await runDurableEffect<BulkLedgerPayload, InvokeBindingReplied>({
      store,
      scopeKey,
      attemptId: createUniqueToken('bulk-row'),
      payload: ledgerPayload,
      admit: () => {
        releaseAdmission()
        return ticket.isCurrent()
      },
      allowBestEffortMutations: host.env.mutationDurability === 'accept-best-effort',
      terminal: 'release',
      clock: host.env.now,
      createId: () => createUniqueToken('bl-rev'),
      isRejectedError: isThrownNotSentRejection,
      dispatch: async (attempt): Promise<DispatchResult<InvokeBindingReplied>> => {
        const { commitment, currentAuthority } = buildDispatchedEffectCommitmentPair({
          spec: ticket.spec,
          e1,
          fallbackTargetIdentity: host.env.targetIdentity,
          roles: host.context().roles,
          branchPlant: ticket.branchPlant,
          destination: binding.name,
          title: binding.label,
          intent: ledgerPayload.intent,
          now: host.env.now(),
          reviewedCommitment,
        })
        const invoked = await invokeMutation(e1, binding, attempt, {
          effectMode: host.env.effectMode,
          commitment,
          currentAuthority,
        })
        if (invoked.kind === 'replied') {
          capturedReply = invoked.reply
          hasReply = true
        }
        return bindingResultToDispatchResult(invoked)
      },
    })
    return { blocked: false, effectResult, capturedReply, hasReply }
  } finally {
    releaseAdmission()
  }
}

function recordBulkRowActivity(options: {
  readonly host: SessionControllerHost
  readonly ticket: SessionWorkTicket
  readonly binding: MutationBinding
  readonly bulk: TableBulkActionSpec
  readonly effectResult: Awaited<
    ReturnType<typeof runDurableEffect<BulkLedgerPayload, InvokeBindingReplied>>
  >
  readonly capturedReply: unknown
  readonly hasReply: boolean
  readonly startedAt: number
  readonly inputsSummary: string
  readonly staleView: boolean
}): void {
  const {
    host,
    ticket,
    binding,
    bulk,
    effectResult,
    capturedReply,
    hasReply,
    startedAt,
    inputsSummary,
    staleView,
  } = options
  const abortedBeforeSend =
    effectResult.outcome === 'rejected' && effectResult.dispatch === 'not-sent' && staleView
  if (abortedBeforeSend) {
    return
  }
  ticket.commit(() => {
    if (hasReply) {
      host.setLastResponse(capturedReply)
    }
    host.recordActivity({
      orchestration: binding.name,
      label: bulk.label,
      mode: binding.mode,
      status: effectOutcomeToActivityStatus(effectResult.outcome),
      durationMs: Math.max(0, host.env.now() - startedAt),
      message: effectResult.message ?? '',
      inputsSummary,
    })
  })
}

async function dispatchDurableBulkRow(options: {
  readonly host: SessionControllerHost
  readonly store: JournalStore
  readonly specId: string
  readonly branchPlant?: string | undefined
  readonly scopeKey: string
  readonly executionEnvelope: SessionExecutionEnvelope
  readonly bulk: TableBulkActionSpec
  readonly binding: MutationBinding
  readonly row: PreparedBulkRow
  readonly rowIndex: number
  readonly total: number
  readonly succeeded: number
  readonly failed: number
  readonly ticket: SessionWorkTicket
  readonly reviewedCommitment?: EffectCommitment | undefined
}): Promise<BulkRowDispatchOutcome> {
  const {
    host,
    store,
    specId,
    branchPlant,
    scopeKey,
    executionEnvelope,
    bulk,
    binding,
    row,
    rowIndex,
    total,
    succeeded,
    failed,
    ticket,
    reviewedCommitment,
  } = options
  const e1 = ticket.e1
  if (!ticket.isCurrent() || e1 === undefined) {
    return {
      kind: 'rejected',
      message: 'Session changed before sending.',
      notSent: true,
      staleView: true,
    }
  }
  const { rowIdentity, inputsSummary } = row
  if (!rowIdentity.ok) {
    return { kind: 'blocked', message: rowIdentity.message }
  }
  const resolvedInputs = freezeCanonicalJson(row.resolvedInputs)
  const pepDenied = enforceBulkRowApprovalPep(
    host,
    ticket,
    executionEnvelope,
    bulk,
    resolvedInputs,
    row.row,
  )
  if (pepDenied !== undefined) {
    return { kind: 'rejected', message: pepDenied, notSent: true, staleView: false }
  }
  const payload = freezeCanonicalJson(row.payload)
  const intent = compileBindingWriteIntent(binding, resolvedInputs, { preparedPayload: payload })
  const ledgerPayload: BulkLedgerPayload = {
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    ownerId: host.env.ownerId,
    executionEnvelope,
    specId,
    ...(branchPlant !== undefined && branchPlant.trim() !== ''
      ? { branchPlant: branchPlant.trim() }
      : {}),
    label: bulk.label,
    bindingKey: bulk.binding,
    orchestration: binding.name,
    rowIndex,
    rowKey: rowIdentity.rowKey,
    inputsSummary,
    resolvedInputs,
    intent,
    total,
    completed: rowIndex + 1,
    succeeded,
    failed,
  }
  const startedAt = host.env.now()
  try {
    const run = await runAdmittedBulkRowEffect({
      host,
      store,
      specId,
      branchPlant,
      scopeKey,
      ledgerPayload,
      e1,
      binding,
      ticket,
      reviewedCommitment,
    })
    if (run.blocked) {
      return { kind: 'blocked', message: run.message }
    }
    const { effectResult, capturedReply, hasReply } = run
    const staleView = !ticket.isCurrent()
    recordBulkRowActivity({
      host,
      ticket,
      binding,
      bulk,
      effectResult,
      capturedReply,
      hasReply,
      startedAt,
      inputsSummary,
      staleView,
    })
    return projectDurableBulkEffectResult({
      specId,
      ledgerPayload,
      effectResult,
      staleView,
      now: host.env.now(),
    })
  } catch (caught: unknown) {
    const message = caught instanceof Error ? caught.message : String(caught)
    return { kind: 'blocked', message }
  }
}

function finishBulkDone(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  total: number,
  succeeded: number,
  failed: number,
  outcomes: readonly BulkRowOutcome[],
  onSuccessClear?: () => void,
): { readonly notice: ExecutionNotice; readonly runOnSuccess: boolean } {
  host.setBulkProgress(undefined)
  const notice: ExecutionNotice = {
    status: failed === 0 ? 'success' : 'failure',
    headline: failed === 0 ? `${bulk.label} completed` : `${bulk.label} finished with issues`,
    guidance:
      failed === 0
        ? formatBulkSuccessGuidance(succeeded, host.getEnterpriseOne()?.user)
        : `${succeeded} succeeded, ${failed} failed out of ${total} selected rows.`,
  }
  host.setNotice(notice)
  host.setBulkSummary(
    failed > 0
      ? {
          bulk,
          label: bulk.label,
          total,
          succeeded,
          failed,
          unconfirmed: 0,
          outcomes,
        }
      : undefined,
  )
  if (failed === 0) {
    onSuccessClear?.()
  }
  host.notify()
  return {
    notice,
    runOnSuccess: failed === 0 && bulk.onSuccess !== undefined && bulk.onSuccess.length > 0,
  }
}

function finishBulkStopped(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  atRow: number,
  total: number,
  succeeded: number,
  failed: number,
  message: string,
  outcomes: readonly BulkRowOutcome[],
  stoppedLedger: BulkLedgerRecord,
): void {
  host.setBulkProgress(undefined)
  host.setRecoveredBulk(stoppedLedger)
  host.setBulkSummary({
    bulk,
    label: bulk.label,
    total,
    succeeded,
    failed,
    unconfirmed: 1,
    outcomes,
  })
  host.setNotice({
    status: 'unknown',
    headline: `${bulk.label} stopped at row ${atRow} of ${total}`,
    guidance: `${succeeded} completed before an unconfirmed response: ${message}`,
  })
  host.notify()
}

function finishBulkBlocked(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  atRow: number,
  total: number,
  succeeded: number,
  failed: number,
  message: string,
  outcomes: readonly BulkRowOutcome[],
): void {
  host.setBulkProgress(undefined)
  host.setBulkSummary(
    outcomes.length > 0 && failed > 0
      ? {
          bulk,
          label: bulk.label,
          total,
          succeeded,
          failed,
          unconfirmed: 0,
          outcomes,
        }
      : undefined,
  )
  host.setNotice({
    status: 'failure',
    headline: `${bulk.label} blocked before row ${atRow} of ${total}`,
    guidance: `${message} Row ${atRow} was not sent to JD Edwards.`,
  })
  host.notify()
}

function finishBulkPausedNotSent(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  atRow: number,
  total: number,
  succeeded: number,
  failed: number,
  message: string,
  outcomes: readonly BulkRowOutcome[],
  authExpired: boolean,
): void {
  const rowWord = failed === 1 ? 'row' : 'rows'
  const unsentClause =
    failed === 1 ? '1 unsent row was not sent' : `${failed} unsent rows were not sent`
  host.setBulkProgress(undefined)
  host.setBulkSummary({
    bulk,
    label: bulk.label,
    total,
    succeeded,
    failed,
    unconfirmed: 0,
    outcomes,
  })
  host.setNotice({
    status: 'failure',
    headline: `${bulk.label} paused before row ${atRow} of ${total}`,
    guidance: authExpired
      ? `${message} ${succeeded} completed; ${failed} unsent ${rowWord} can be resumed after signing in.`
      : `${message} ${succeeded} completed; ${unsentClause} to JD Edwards. Resolve the issue before retrying.`,
  })
  host.notify()
}

interface BulkRunLoopState {
  succeeded: number
  failed: number
  readonly outcomes: BulkRowOutcome[]
}

function handleBulkRowOutcome(options: {
  readonly host: SessionControllerHost
  readonly bulk: TableBulkActionSpec
  readonly rows: readonly PreparedBulkRow[]
  readonly row: Readonly<Record<string, unknown>>
  readonly rowIndex: number
  readonly total: number
  readonly ticket: SessionWorkTicket
  readonly res: BulkRowDispatchOutcome
  readonly state: BulkRunLoopState
}): 'continue' | 'stop' {
  const { host, bulk, rows, row, rowIndex, total, ticket, res, state } = options
  if (res.kind === 'blocked') {
    ticket.commit(() => {
      finishBulkBlocked(
        host,
        bulk,
        rowIndex + 1,
        total,
        state.succeeded,
        state.failed,
        res.message,
        state.outcomes,
      )
    })
    return 'stop'
  }
  if (res.kind === 'uncertain') {
    state.outcomes.push({ rowIndex, row, status: 'unknown', message: res.message })
    ticket.requireReconcile()
    ticket.commit(() => {
      finishBulkStopped(
        host,
        bulk,
        rowIndex + 1,
        total,
        state.succeeded,
        state.failed,
        res.message,
        state.outcomes,
        res.ledger,
      )
    })
    return 'stop'
  }
  if (res.kind === 'confirmed') {
    state.succeeded += 1
    state.outcomes.push({ rowIndex, row, status: 'success', message: res.message })
    return res.staleView ? 'stop' : 'continue'
  }
  if (res.staleView) {
    return 'stop'
  }
  if (res.notSent) {
    for (let k = rowIndex; k < rows.length; k += 1) {
      const unsent = rows[k]
      if (unsent === undefined) {
        continue
      }
      state.failed += 1
      state.outcomes.push({
        rowIndex: k,
        row: unsent.row,
        status: 'failure',
        message: res.message,
      })
    }
    ticket.commit(() => {
      finishBulkPausedNotSent(
        host,
        bulk,
        rowIndex + 1,
        total,
        state.succeeded,
        state.failed,
        res.message,
        state.outcomes,
        res.authExpired === true,
      )
    })
    return 'stop'
  }
  state.failed += 1
  state.outcomes.push({ rowIndex, row, status: 'failure', message: res.message })
  return 'continue'
}

export type BulkBatchRowStatus = 'unsent' | 'confirmed' | 'rejected' | 'uncertain'

export interface BulkBatchManifestEntry {
  readonly rowIndex: number
  readonly rowKey: string
  readonly status: BulkBatchRowStatus
  readonly message?: string | undefined
}

export interface BulkBatchManifestRecord {
  readonly schemaVersion: typeof EXECUTION_ENVELOPE_SCHEMA_VERSION
  readonly batchId: string
  readonly bulkId: string
  readonly label: string
  readonly total: number
  readonly rows: readonly BulkBatchManifestEntry[]
  readonly updatedAt: number
}

/** Canonical durable scope key for a bulk batch's per-row progress manifest. */
export function bulkBatchManifestScopeKey(
  scope: EffectScopeInput,
  bulkId: string | undefined,
  destination?: {
    readonly environment?: string | undefined
    readonly targetIdentity?: string | undefined
  },
): string {
  const cleanId = (bulkId ?? '').trim() || 'default'
  if (destination === undefined) {
    return effectScopeKey('bulk-manifest', scope, cleanId)
  }
  const envPart = destination.environment?.trim().toUpperCase() || 'default'
  const targetPart = destination.targetIdentity?.trim() || 'default'
  return effectScopeKey('bulk-manifest', scope, cleanId, envPart, targetPart)
}

/** Reads the persisted per-row bulk progress manifest for `(scope, bulkId)`, if present. */
export async function readBulkBatchManifestAsync(
  scope: EffectScopeInput,
  bulkId: string,
  env: StackRuntimeEnv,
  destination?: {
    readonly environment?: string | undefined
    readonly targetIdentity?: string | undefined
  },
): Promise<BulkBatchManifestRecord | undefined> {
  const store = createStackMutationJournalStore(env)
  if (store.data === undefined) {
    return undefined
  }
  const exactKey = bulkBatchManifestScopeKey(scope, bulkId, destination)
  const entry = await getJournalIndexRecord<BulkBatchManifestRecord>(store, exactKey)
  if (entry !== null && entry.status === 'ok') {
    return entry.value
  }
  if (destination !== undefined) {
    return undefined
  }
  const scoped = await listJournalIndexRecords<BulkBatchManifestRecord>(store, `${exactKey}|`)
  const firstOk = scoped.find((candidate) => candidate.status === 'ok')
  return firstOk !== undefined && firstOk.status === 'ok' ? firstOk.value : undefined
}

/** Clears a completed or operator-dismissed bulk batch progress manifest. */
export async function clearBulkBatchManifestAsync(
  scope: EffectScopeInput,
  bulkId: string,
  env: StackRuntimeEnv,
  destination?: {
    readonly environment?: string | undefined
    readonly targetIdentity?: string | undefined
  },
): Promise<void> {
  const store = createStackMutationJournalStore(env)
  if (store.data === undefined) {
    return
  }
  const exactKey = bulkBatchManifestScopeKey(scope, bulkId, destination)
  await deleteJournalIndexRecord({
    store,
    scopeKey: exactKey,
  })
  if (destination !== undefined) {
    return
  }
  const scoped = await listJournalIndexRecords<BulkBatchManifestRecord>(store, `${exactKey}|`)
  for (const item of scoped) {
    await deleteJournalIndexRecord({ store, scopeKey: item.key })
  }
}

async function persistBulkManifestBestEffort(
  store: JournalStore,
  manifestKey: string,
  record: BulkBatchManifestRecord,
): Promise<void> {
  if (store.data === undefined) {
    return
  }
  try {
    await putJournalIndexRecord({ store, scopeKey: manifestKey, payload: record })
  } catch {
    // Non-fatal on storages without data index support; row-level claims remain authoritative.
  }
}

async function clearBulkManifestBestEffort(
  store: JournalStore,
  manifestKey: string,
): Promise<void> {
  if (store.data === undefined) {
    return
  }
  try {
    await deleteJournalIndexRecord({ store, scopeKey: manifestKey })
  } catch {
    // Best-effort cleanup of completed manifest.
  }
}

function rowKeyOf(row: PreparedBulkRow, rowIndex: number): string {
  return row.rowIdentity.ok ? row.rowIdentity.rowKey : `row#${rowIndex + 1}`
}

function buildInitialManifest(
  bulk: TableBulkActionSpec,
  rows: readonly PreparedBulkRow[],
  priorConfirmed: ReadonlySet<string>,
  nowMs: number,
): BulkBatchManifestRecord {
  return {
    schemaVersion: EXECUTION_ENVELOPE_SCHEMA_VERSION,
    batchId: createUniqueToken('batch'),
    bulkId: bulk.binding || bulk.label,
    label: bulk.label,
    total: rows.length,
    rows: rows.map((row, rowIndex) => {
      const rowKey = rowKeyOf(row, rowIndex)
      return {
        rowIndex,
        rowKey,
        status: priorConfirmed.has(rowKey) ? 'confirmed' : 'unsent',
      }
    }),
    updatedAt: nowMs,
  }
}

function updateManifestRowStatus(
  manifest: BulkBatchManifestRecord,
  rowIndex: number,
  status: BulkBatchRowStatus,
  message: string | undefined,
  nowMs: number,
): BulkBatchManifestRecord {
  return {
    ...manifest,
    rows: manifest.rows.map((entry, idx) =>
      idx === rowIndex
        ? { ...entry, status, ...(message !== undefined ? { message } : {}) }
        : entry,
    ),
    updatedAt: nowMs,
  }
}

function bulkRowStatusFromOutcome(res: BulkRowDispatchOutcome): BulkBatchRowStatus {
  switch (res.kind) {
    case 'confirmed':
      return 'confirmed'
    case 'uncertain':
      return 'uncertain'
    case 'blocked':
      return 'unsent'
    case 'rejected':
      return res.notSent ? 'unsent' : 'rejected'
    default:
      return assertNever(res)
  }
}

async function loadPriorConfirmedBulkKeys(
  store: JournalStore,
  manifestKey: string,
): Promise<ReadonlySet<string>> {
  if (store.data === undefined) {
    return new Set()
  }
  try {
    const existing = await getJournalIndexRecord<BulkBatchManifestRecord>(store, manifestKey)
    if (existing === null || existing.status !== 'ok') {
      return new Set()
    }
    return new Set(
      existing.value.rows.filter((entry) => entry.status === 'confirmed').map((e) => e.rowKey),
    )
  } catch {
    return new Set()
  }
}

async function prepareBulkMutationRun(options: {
  readonly host: SessionControllerHost
  readonly ticket: SessionWorkTicket
  readonly store: JournalStore
  readonly effectScope: EffectScope
  readonly scopeKey: string
  readonly bulk: TableBulkActionSpec
  readonly binding: OrchestrationBinding
  readonly rows: readonly PreparedBulkRow[]
}): Promise<
  | {
      readonly blocked: true
    }
  | {
      readonly blocked: false
      readonly manifestKey: string
      readonly priorConfirmed: ReadonlySet<string>
      readonly manifest: BulkBatchManifestRecord
    }
> {
  const { host, ticket, store, effectScope, scopeKey, bulk, binding, rows } = options
  const manifestKey = bulkBatchManifestScopeKey(effectScope, bulk.binding || bulk.label, {
    environment: ticket.envelope.environment,
    targetIdentity: ticket.envelope.targetIdentity,
  })
  if (binding.mode !== 'mutation') {
    const empty = new Set<string>()
    return {
      blocked: false,
      manifestKey,
      priorConfirmed: empty,
      manifest: buildInitialManifest(bulk, rows, empty, host.env.now()),
    }
  }
  const prepLease = await acquireDurableScopeAdmissionLock(store, host.env, effectScope)
  let crossBlocking: Awaited<ReturnType<typeof findBlockingScopeClaimAsync>>
  try {
    crossBlocking = await findBlockingScopeClaimAsync(store, effectScope, scopeKey, {
      environment: ticket.envelope.environment,
      targetIdentity: ticket.envelope.targetIdentity,
    })
  } finally {
    prepLease.release()
  }
  if (crossBlocking !== undefined) {
    ticket.commit(() => {
      finishBulkBlocked(
        host,
        bulk,
        1,
        rows.length,
        0,
        0,
        `Another tab or earlier action has an unresolved ${crossBlocking.status} claim ("${crossBlocking.scopeKey}") in this Stack. Refresh and reconcile before starting a batch.`,
        [],
      )
    })
    return { blocked: true }
  }
  const priorConfirmed = await loadPriorConfirmedBulkKeys(store, manifestKey)
  const manifest = buildInitialManifest(bulk, rows, priorConfirmed, host.env.now())
  return { blocked: false, manifestKey, priorConfirmed, manifest }
}

async function executeAndRecordBulkRow(options: {
  readonly host: SessionControllerHost
  readonly store: JournalStore
  readonly effectScope: EffectScope
  readonly scopeKey: string
  readonly executionEnvelope: SessionExecutionEnvelope
  readonly bulk: TableBulkActionSpec
  readonly binding: OrchestrationBinding
  readonly row: PreparedBulkRow
  readonly rowIndex: number
  readonly total: number
  readonly state: BulkRunLoopState
  readonly ticket: SessionWorkTicket
  readonly reviewedCommitment?: EffectCommitment | undefined
  readonly manifestKey: string
  readonly manifest: BulkBatchManifestRecord
}): Promise<{
  readonly res: BulkRowDispatchOutcome
  readonly manifest: BulkBatchManifestRecord
}> {
  const {
    host,
    store,
    effectScope,
    scopeKey,
    executionEnvelope,
    bulk,
    binding,
    row,
    rowIndex,
    total,
    state,
    ticket,
    reviewedCommitment,
    manifestKey,
  } = options
  let manifest = options.manifest
  const res =
    binding.mode === 'mutation'
      ? await dispatchDurableBulkRow({
          host,
          store,
          specId: effectScope.stackId,
          branchPlant: effectScope.branchPlant,
          scopeKey,
          executionEnvelope,
          bulk,
          binding,
          row,
          rowIndex,
          total,
          succeeded: state.succeeded,
          failed: state.failed,
          ticket,
          reviewedCommitment,
        })
      : await dispatchQueryBulkRow(host, bulk, binding, row, ticket)
  if (binding.mode === 'mutation') {
    const rowMsg = 'message' in res ? res.message : undefined
    manifest = updateManifestRowStatus(
      manifest,
      rowIndex,
      bulkRowStatusFromOutcome(res),
      rowMsg,
      host.env.now(),
    )
    await persistBulkManifestBestEffort(store, manifestKey, manifest)
  }
  return { res, manifest }
}

async function runLockedBulk(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  effectScope: EffectScope,
  bulk: TableBulkActionSpec,
  binding: OrchestrationBinding,
  rows: readonly PreparedBulkRow[],
  onSuccessClear?: () => void,
  reviewedRowCommitments?: readonly EffectCommitment[],
): Promise<{ readonly notice: ExecutionNotice; readonly runOnSuccess: boolean } | undefined> {
  const store = createStackMutationJournalStore(host.env)
  const executionEnvelope = ticket.envelope
  const scopeKey =
    executionEnvelope !== undefined
      ? bulkLedgerDestinationScopeKey(effectScope, {
          environment: executionEnvelope.environment,
          userId: executionEnvelope.userId,
          targetIdentity: executionEnvelope.targetIdentity,
        })
      : bulkLedgerScopeKey(effectScope)
  const prep = await prepareBulkMutationRun({
    host,
    ticket,
    store,
    effectScope,
    scopeKey,
    bulk,
    binding,
    rows,
  })
  if (prep.blocked) {
    return undefined
  }
  const { manifestKey, priorConfirmed } = prep
  let manifest = prep.manifest
  const state: BulkRunLoopState = { succeeded: 0, failed: 0, outcomes: [] }
  ticket.commit(() => {
    host.setNotice(undefined)
    host.setBulkSummary(undefined)
    host.setRecoveredBulk(undefined)
    host.setBulkProgress({
      label: bulk.label,
      completed: 0,
      total: rows.length,
      succeeded: 0,
      failed: 0,
    })
    host.notify()
  })

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row === undefined) {
      continue
    }
    if (!ticket.isCurrent()) {
      return undefined
    }
    if (binding.mode === 'mutation' && priorConfirmed.has(rowKeyOf(row, i))) {
      state.succeeded += 1
      state.outcomes.push({
        rowIndex: i,
        row: row.row,
        status: 'success',
        message: 'Already confirmed in prior batch attempt (skipped replay).',
      })
      continue
    }
    const step = await executeAndRecordBulkRow({
      host,
      store,
      effectScope,
      scopeKey,
      executionEnvelope,
      bulk,
      binding,
      row,
      rowIndex: i,
      total: rows.length,
      state,
      ticket,
      reviewedCommitment: reviewedRowCommitments?.[i],
      manifestKey,
      manifest,
    })
    manifest = step.manifest
    const res = step.res

    const next = handleBulkRowOutcome({
      host,
      bulk,
      rows,
      row: row.row,
      rowIndex: i,
      total: rows.length,
      ticket,
      res,
      state,
    })
    if (next === 'stop') {
      return undefined
    }
    ticket.commit(() => {
      host.setBulkProgress({
        label: bulk.label,
        completed: i + 1,
        total: rows.length,
        succeeded: state.succeeded,
        failed: state.failed,
      })
      host.notify()
    })
  }

  if (binding.mode === 'mutation') {
    await clearBulkManifestBestEffort(store, manifestKey)
  }
  return ticket.commit(() =>
    finishBulkDone(
      host,
      bulk,
      rows.length,
      state.succeeded,
      state.failed,
      state.outcomes,
      onSuccessClear,
    ),
  )
}

function resolveBulkEffectScope(
  host: SessionControllerHost,
  fallbackSpecId: string,
): EffectScope | undefined {
  const existing = host.getActiveEffectScope?.()
  if (existing !== undefined) {
    return existing
  }
  const specId = host.getActiveSpecId() || fallbackSpecId
  if (specId === '') {
    return undefined
  }
  const branchPlant = host.getActiveBranchPlant?.()
  return branchPlant !== undefined ? { stackId: specId, branchPlant } : { stackId: specId }
}

function prepBulk(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  binding: OrchestrationBinding,
  rows: readonly Readonly<Record<string, unknown>>[],
  token?: string,
) {
  const evaluated = rows.map((row, rowIndex) => {
    const resolvedInputs = resolveInputs(bulk.inputs, host.context(row))
    const payload = buildOrchestrationPayload(binding, resolvedInputs)
    const inputsSummary = summarizeInputs(resolvedInputs)
    const rowIdentity = deriveBulkRowIdentity(bulk, row, resolvedInputs, rowIndex)
    return { row, rowIndex, resolvedInputs, payload, inputsSummary, rowIdentity }
  })
  return host.prepareAction?.(bulk.binding, evaluated, token)
}

function evaluateBulkRowApproval(
  host: SessionControllerHost,
  policy: NonNullable<
    NonNullable<ReturnType<SessionControllerHost['getSpec']>>['approvals']
  >[string],
  bulk: TableBulkActionSpec,
  row: Readonly<Record<string, unknown>>,
  rowIndex: number,
  nowMs: number,
): string | undefined {
  const ctx = host.context(row)
  const decision = decideApproval({
    tiers: policy.tiers,
    amountValue: evaluateExpr(bulk.approvalAmountExpr ?? policy.amountExpr, ctx),
    operatorRoles: ctx.roles ?? [],
    submittedAtMs: undefined,
    nowMs,
  })
  if (decision.authorized) {
    return undefined
  }
  const tierLabel = decision.requiredTier?.label ?? 'higher'
  const reason =
    decision.blockedReason ?? `Row ${rowIndex + 1} requires ${tierLabel} approval authority.`
  return `Row ${rowIndex + 1} blocked by ${policy.label}: ${reason}`
}

function checkBulkRowSodPrecheck(
  host: SessionControllerHost,
  policy: NonNullable<
    NonNullable<ReturnType<SessionControllerHost['getSpec']>>['approvals']
  >[string],
  bulk: TableBulkActionSpec,
  row: Readonly<Record<string, unknown>>,
  rowIndex: number,
): string | undefined {
  const ctx = host.context(row)
  const rowRequester = resolveBulkRowRequester(bulk, ctx, resolveInputs(bulk.inputs, ctx), row)
  if (policy.requireRequesterForSod === true && rowRequester === undefined) {
    return `Row ${rowIndex + 1} blocked by ${policy.label}: Separation of duties requires a non-empty requester identity; cannot verify approver differs from requester.`
  }
  const approverUserId = host.getEnterpriseOne()?.user.userId.trim() ?? ctx.user.userId.trim()
  if (
    rowRequester !== undefined &&
    approverUserId !== '' &&
    rowRequester.toUpperCase() === approverUserId.toUpperCase()
  ) {
    return `Row ${rowIndex + 1} blocked by ${policy.label}: Self-approval is blocked by separation of duties; a different authorized operator must approve.`
  }
  return undefined
}

function evaluateBulkBatchApprovals(
  host: SessionControllerHost,
  policy: NonNullable<
    NonNullable<ReturnType<SessionControllerHost['getSpec']>>['approvals']
  >[string],
  bulk: TableBulkActionSpec,
  rows: readonly Readonly<Record<string, unknown>>[],
): string | undefined {
  const nowMs = host.env.now()
  let sodBlockedCount = 0
  let firstSodDenial: string | undefined
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row === undefined) {
      continue
    }
    const denial = evaluateBulkRowApproval(host, policy, bulk, row, i, nowMs)
    if (denial !== undefined) {
      return denial
    }
    const sodDenial = checkBulkRowSodPrecheck(host, policy, bulk, row, i)
    if (sodDenial !== undefined) {
      sodBlockedCount += 1
      firstSodDenial ??= sodDenial
    }
  }
  return rows.length > 0 && sodBlockedCount === rows.length ? firstSodDenial : undefined
}

function checkBulkApprovalPolicy(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  rows: readonly Readonly<Record<string, unknown>>[],
): string | undefined {
  const policyId = bulk.approvalPolicyId?.trim()
  if (!policyId) {
    return undefined
  }
  const policy = host.getSpec()?.approvals?.[policyId]
  if (policy === undefined) {
    return `Approval policy "${policyId}" is not declared on this Stack; bulk action blocked.`
  }
  return evaluateBulkBatchApprovals(host, policy, bulk, rows)
}

function blockOnBulkApprovalPolicy(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  rows: readonly Readonly<Record<string, unknown>>[],
): boolean {
  const approvalDenial = checkBulkApprovalPolicy(host, bulk, rows)
  if (approvalDenial === undefined) {
    return false
  }
  host.setNotice({
    status: 'failure',
    headline: `${bulk.label} blocked by approval policy`,
    guidance: `${approvalDenial} Nothing was sent to JD Edwards.`,
  })
  host.notify()
  return true
}

async function readBlockingBulkLedgerForRun(
  host: SessionControllerHost,
  effectScope: EffectScope,
  bulkLabel: string,
  envelope: SessionExecutionEnvelope | undefined,
  isFresh: () => boolean,
): Promise<{ readonly blocked: boolean }> {
  let unacknowledged: BulkLedgerRecord | undefined
  try {
    unacknowledged = await readBulkLedgerAsync(effectScope, host.env, {
      environment: envelope?.environment,
      targetIdentity: envelope?.targetIdentity,
    })
  } catch (caught: unknown) {
    if (isFresh()) {
      const detail = caught instanceof Error ? caught.message : String(caught)
      host.setNotice({
        status: 'failure',
        headline: `Could not verify previous batch state for ${bulkLabel}`,
        guidance: `${detail} Nothing was sent to JD Edwards.`,
      })
      host.notify()
    }
    return { blocked: true }
  }
  if (!isFresh()) {
    return { blocked: true }
  }
  if (unacknowledged !== undefined) {
    host.setRecoveredBulk(unacknowledged)
    host.setNotice({
      status: 'unknown',
      headline: 'Review previous batch before starting a new one',
      guidance:
        'An earlier batch stopped or was interrupted. Attest whether the interrupted row posted in JD Edwards before starting a new batch.',
    })
    host.notify()
    return { blocked: true }
  }
  return { blocked: false }
}

async function runLockedBulkEntry(options: {
  readonly host: SessionControllerHost
  readonly effectScope: EffectScope
  readonly bulk: TableBulkActionSpec
  readonly binding: OrchestrationBinding
  readonly prepared: PreparedActionEnvelope<readonly PreparedBulkRow[]>
  readonly onSuccessClear?: (() => void) | undefined
  readonly reviewedRowCommitments?: readonly EffectCommitment[] | undefined
  readonly isFresh: () => boolean
}): Promise<void> {
  const {
    host,
    effectScope,
    bulk,
    binding,
    prepared,
    onSuccessClear,
    reviewedRowCommitments,
    isFresh,
  } = options
  if (!isFresh()) {
    return
  }
  const ledgerCheck = await readBlockingBulkLedgerForRun(
    host,
    effectScope,
    bulk.label,
    prepared.envelope,
    isFresh,
  )
  if (ledgerCheck.blocked) {
    return
  }
  const bulkOutcome = await host.runWork('bulk', (ticket) =>
    host.withCloseGuard(true, () =>
      runLockedBulk(
        host,
        ticket,
        ticket.effectScope ?? effectScope,
        bulk,
        binding,
        prepared.evaluatedPayload,
        onSuccessClear,
        reviewedRowCommitments,
      ),
    ),
  )
  if (bulkOutcome?.runOnSuccess === true && bulk.onSuccess !== undefined) {
    await host.runActions(bulk.onSuccess)
    if (host.getNotice() === undefined) {
      host.setNotice(bulkOutcome.notice)
      host.notify()
    }
  }
}

function resolveBulkStartContext(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  binding: OrchestrationBinding,
  rows: readonly Readonly<Record<string, unknown>>[],
  preparedArg?: PreparedActionEnvelope<readonly PreparedBulkRow[]>,
) {
  const spec = host.getSpec()
  if (
    host.isDisposed() ||
    host.getEnterpriseOne() === undefined ||
    spec === undefined ||
    blockOnBulkApprovalPolicy(host, bulk, rows)
  ) {
    return undefined
  }
  const effectScope = resolveBulkEffectScope(host, spec.meta.id)
  const prepared = preparedArg ?? prepBulk(host, bulk, binding, rows)
  if (effectScope === undefined || prepared === undefined) {
    return undefined
  }
  return { spec, effectScope, prepared }
}

export async function executeSessionBulk(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  binding: OrchestrationBinding,
  rows: readonly Readonly<Record<string, unknown>>[],
  onSuccessClear?: () => void,
  preparedArg?: PreparedActionEnvelope<readonly PreparedBulkRow[]>,
  reviewedRowCommitments?: readonly EffectCommitment[],
): Promise<void> {
  const start = resolveBulkStartContext(host, bulk, binding, rows, preparedArg)
  if (start === undefined) {
    return
  }
  const { spec, effectScope, prepared } = start
  const isFresh = (): boolean => host.isPreparedEnvelopeFresh?.(prepared) === true
  if (binding.mode === 'mutation') {
    await host.awaitHydration()
    if (!isFresh()) {
      return
    }
    const syntheticCall: CallAction = {
      type: 'callOrchestration',
      binding: bulk.binding,
      inputs: bulk.inputs,
    }
    const tagFaults = findBadQualityTagsForCall(spec, syntheticCall, host.getTagSnapshot())
    if (
      !host.preflightMutationGate({
        label: bulk.label,
        orchestration: binding.name,
        mode: binding.mode,
        tagFaults,
      })
    ) {
      return
    }
  }
  const lockResult = await holdStackBulkLock(
    effectScope,
    () =>
      runLockedBulkEntry({
        host,
        effectScope,
        bulk,
        binding,
        prepared,
        onSuccessClear,
        reviewedRowCommitments,
        isFresh,
      }),
    host.env,
  )
  if (lockResult.kind === 'busy' && isFresh()) {
    host.setNotice({
      status: 'unknown',
      headline: `${bulk.label} is already running`,
      guidance:
        'Another tab is currently running a batch for this Stack. Wait for it to finish before starting another.',
    })
    host.notify()
  }
}

function buildBulkRowCommitments(options: {
  readonly host: SessionControllerHost
  readonly spec: NonNullable<ReturnType<SessionControllerHost['getSpec']>>
  readonly binding: OrchestrationBinding
  readonly evaluatedRows: readonly PreparedBulkRow[]
}): {
  readonly rowCommitments: readonly EffectCommitment[] | undefined
  readonly batchFacts: readonly { readonly key: string; readonly value: string }[]
} {
  const { host, spec, binding, evaluatedRows } = options
  const e1 = host.getEnterpriseOne()
  const roles = host.context().roles
  const fallbackRoles = e1?.user.role ? [e1.user.role] : []
  const effectiveRoles = roles !== undefined && roles.length > 0 ? roles : fallbackRoles
  const now = host.env.now()
  const branchPlant = host.getActiveBranchPlant?.()
  const targetIdentity = e1?.targetIdentity ?? host.env.targetIdentity
  const rowCommitments =
    e1 !== undefined && binding.mode === 'mutation'
      ? evaluatedRows.map((entry) => {
          const compiledIntent = compileBindingWriteIntent(binding, entry.resolvedInputs, {
            preparedPayload: entry.payload,
          })
          return buildSessionEffectCommitment({
            spec,
            environment: e1.user.environment ?? '',
            targetIdentity,
            userId: e1.user.userId,
            roles: effectiveRoles,
            branchPlant,
            destination: binding.name,
            canonicalPayload: extractIntentCommitmentPayload(compiledIntent),
            title: binding.label,
            facts: collectConfirmationFacts(entry.resolvedInputs),
            now,
          })
        })
      : undefined
  const batchFacts = [
    { key: 'Rows', value: String(evaluatedRows.length) },
    ...evaluatedRows.slice(0, 6).map((entry, idx) => ({
      key: `Row ${idx + 1}`,
      value: entry.inputsSummary,
    })),
  ]
  return { rowCommitments, batchFacts }
}

function promptBulkConfirmation(options: {
  readonly host: SessionControllerHost
  readonly spec: NonNullable<ReturnType<SessionControllerHost['getSpec']>>
  readonly bulk: TableBulkActionSpec
  readonly binding: OrchestrationBinding
  readonly rows: readonly Readonly<Record<string, unknown>>[]
  readonly prepared: PreparedActionEnvelope<readonly PreparedBulkRow[]>
  readonly onSuccessClear?: (() => void) | undefined
}): void {
  const { host, spec, bulk, binding, rows, prepared, onSuccessClear } = options
  const prompt = buildBulkConfirmPrompt({
    spec,
    bulk,
    binding,
    rows,
    user: host.getEnterpriseOne()?.user,
  })
  const { rowCommitments, batchFacts } = buildBulkRowCommitments({
    host,
    spec,
    binding,
    evaluatedRows: prepared.evaluatedPayload,
  })
  host.promptConfirm({
    title: prompt.title,
    message: prompt.message,
    actionLabel: prompt.actionLabel,
    bindingKey: bulk.binding,
    touches: binding.touches,
    facts: batchFacts,
    ...(rowCommitments?.[0] !== undefined ? { commitment: rowCommitments[0] } : {}),
    confirmToken: prepared.confirmToken,
    run: () =>
      executeSessionBulk(host, bulk, binding, rows, onSuccessClear, prepared, rowCommitments),
  })
}

export function runSessionBulkAction(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  rows: readonly Readonly<Record<string, unknown>>[],
  onSuccessClear?: () => void,
): void {
  const spec = host.getSpec()
  if (spec === undefined || rows.length === 0) {
    return
  }
  const binding = spec.orchestrations[bulk.binding]
  if (binding === undefined || host.blockIfBulkGridInvalid(spec, bulk, rows)) {
    return
  }
  const approvalDenial = checkBulkApprovalPolicy(host, bulk, rows)
  if (approvalDenial !== undefined) {
    host.setNotice({
      status: 'failure',
      headline: `${bulk.label} blocked by approval policy`,
      guidance: `${approvalDenial} Nothing was sent to JD Edwards.`,
    })
    host.notify()
    return
  }
  const confirms =
    binding.mode === 'mutation' && (bulk.confirm === true || binding.confirmMessage !== undefined)
  const prepared = prepBulk(host, bulk, binding, rows, confirms ? createConfirmToken() : undefined)
  if (!prepared) {
    return
  }
  if (confirms) {
    promptBulkConfirmation({ host, spec, bulk, binding, rows, prepared, onSuccessClear })
    return
  }
  void executeSessionBulk(host, bulk, binding, rows, onSuccessClear, prepared)
}

export function retrySessionFailedBulkRows(host: SessionControllerHost): void {
  const summary = host.getBulkSummary()
  if (summary === undefined) {
    return
  }
  const failedRows = summary.outcomes
    .filter((item) => item.status === 'failure')
    .map((item) => item.row)
  if (failedRows.length === 0) {
    return
  }
  runSessionBulkAction(host, summary.bulk, failedRows)
}
