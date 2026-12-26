import {
  freezeCanonicalJson,
  runDurableEffect,
  type DispatchResult,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { isAisSessionExpiredError } from '@tamesystems/rondo-host'

import {
  holdStackBulkLock,
  readBulkLedgerAsync,
  type BulkLedgerRecord,
  type BulkRowOutcome,
} from './bulk-recovery.ts'
import { isThrownNotSentRejection, type JdeOutcomeStatus } from './classify.ts'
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
  bulkLedgerScopeKey,
  createStackMutationJournalStore,
  createUniqueToken,
  journalRecordToBulkLedger,
  type BulkLedgerPayload,
} from './mutation-checkpoint-journal.ts'
import { buildOrchestrationPayload } from './payload.ts'
import type { EffectScope } from './scope-key.ts'
import type { SessionControllerHost, SessionWorkTicket } from './session-controller-host.ts'
import { createConfirmToken, type PreparedActionEnvelope } from './session-dispatch-gate.ts'
import {
  buildBulkConfirmPrompt,
  formatBulkSuccessGuidance,
  resolveInputs,
  summarizeInputs,
  type CallAction,
} from './session-helpers.ts'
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
  let capturedReply: unknown
  let hasReply = false
  try {
    const effectResult = await runDurableEffect<BulkLedgerPayload, InvokeBindingReplied>({
      store,
      scopeKey,
      attemptId: createUniqueToken('bulk-row'),
      payload: ledgerPayload,
      admit: () => ticket.isCurrent(),
      allowBestEffortMutations: host.env.mutationDurability === 'accept-best-effort',
      terminal: 'release',
      clock: host.env.now,
      createId: () => createUniqueToken('bl-rev'),
      isRejectedError: isThrownNotSentRejection,
      dispatch: async (attempt): Promise<DispatchResult<InvokeBindingReplied>> => {
        const invoked = await invokeMutation(e1, binding, attempt, {
          effectMode: host.env.effectMode,
        })
        if (invoked.kind === 'replied') {
          capturedReply = invoked.reply
          hasReply = true
        }
        return bindingResultToDispatchResult(invoked)
      },
    })
    const staleView = !ticket.isCurrent()
    const abortedBeforeSend =
      effectResult.outcome === 'rejected' && effectResult.dispatch === 'not-sent' && staleView
    if (!abortedBeforeSend) {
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

async function runLockedBulk(
  host: SessionControllerHost,
  ticket: SessionWorkTicket,
  effectScope: EffectScope,
  bulk: TableBulkActionSpec,
  binding: OrchestrationBinding,
  rows: readonly PreparedBulkRow[],
  onSuccessClear?: () => void,
): Promise<{ readonly notice: ExecutionNotice; readonly runOnSuccess: boolean } | undefined> {
  const store = createStackMutationJournalStore(host.env)
  const scopeKey = bulkLedgerScopeKey(effectScope)
  const executionEnvelope = ticket.envelope
  const state: BulkRunLoopState = {
    succeeded: 0,
    failed: 0,
    outcomes: [],
  }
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
            rowIndex: i,
            total: rows.length,
            succeeded: state.succeeded,
            failed: state.failed,
            ticket,
          })
        : await dispatchQueryBulkRow(host, bulk, binding, row, ticket)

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

export async function executeSessionBulk(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  binding: OrchestrationBinding,
  rows: readonly Readonly<Record<string, unknown>>[],
  onSuccessClear?: () => void,
  preparedArg?: PreparedActionEnvelope<readonly PreparedBulkRow[]>,
): Promise<void> {
  const spec = host.getSpec()
  if (host.isDisposed() || host.getEnterpriseOne() === undefined || spec === undefined) {
    return
  }
  const effectScope = resolveBulkEffectScope(host, spec.meta.id)
  const prepared = preparedArg ?? prepBulk(host, bulk, binding, rows)
  if (effectScope === undefined || prepared === undefined) {
    return
  }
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
    async () => {
      if (!isFresh()) {
        return
      }
      let unacknowledged: BulkLedgerRecord | undefined
      try {
        unacknowledged = await readBulkLedgerAsync(effectScope, host.env)
      } catch (caught: unknown) {
        if (!isFresh()) {
          return
        }
        const detail = caught instanceof Error ? caught.message : String(caught)
        host.setNotice({
          status: 'failure',
          headline: `Could not verify previous batch state for ${bulk.label}`,
          guidance: `${detail} Nothing was sent to JD Edwards.`,
        })
        host.notify()
        return
      }
      if (!isFresh()) {
        return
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
    },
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
  const confirms =
    binding.mode === 'mutation' && (bulk.confirm === true || binding.confirmMessage !== undefined)
  const prepared = prepBulk(host, bulk, binding, rows, confirms ? createConfirmToken() : undefined)
  if (!prepared) {
    return
  }
  if (confirms) {
    const prompt = buildBulkConfirmPrompt({
      spec,
      bulk,
      binding,
      rows,
      user: host.getEnterpriseOne()?.user,
    })
    host.promptConfirm({
      title: prompt.title,
      message: prompt.message,
      actionLabel: prompt.actionLabel,
      bindingKey: bulk.binding,
      touches: binding.touches,
      confirmToken: prepared.confirmToken,
      run: () => executeSessionBulk(host, bulk, binding, rows, onSuccessClear, prepared),
    })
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
