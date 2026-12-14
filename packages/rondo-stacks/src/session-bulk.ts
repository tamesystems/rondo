import {
  runDurableEffect,
  type DispatchResult,
  type JournalStore,
} from '@tamesystems/durable-effects'
import { OutcomeUnknownError } from '@tamesystems/rondo-host'

import {
  holdStackBulkLock,
  readBulkLedgerAsync,
  type BulkLedgerRecord,
  type BulkRowOutcome,
} from './bulk-recovery.ts'
import { classifyJdeMutationOutcome, type JdeOutcomeStatus } from './classify.ts'
import { findBadQualityTagsForCall } from './ignition-tags.ts'
import {
  bulkLedgerScopeKey,
  createStackMutationJournalStore,
  createUniqueToken,
  journalRecordToBulkLedger,
  type BulkLedgerPayload,
} from './mutation-checkpoint-journal.ts'
import { buildOrchestrationPayload } from './payload.ts'
import type { SessionControllerHost } from './session-controller-host.ts'
import {
  buildBulkConfirmPrompt,
  formatBulkSuccessGuidance,
  invokeBindingPayload,
  resolveInputs,
  summarizeInputs,
  type CallAction,
} from './session-helpers.ts'
import type { OrchestrationBinding, TableBulkActionSpec } from './spec.ts'
import type { ExecutionNotice } from './stack-session.ts'

// Internal Web Lock + `@tamesystems/durable-effects` guarded bulk batch execution,
// interrupted-ledger recovery, and retry controller.

async function bestEffortClearBulkSettled(
  store: JournalStore,
  scopeKey: string,
  revision: string | undefined,
): Promise<void> {
  if (revision === undefined) {
    return
  }
  try {
    await store.clear(scopeKey, revision)
  } catch {
    // Settled `confirmed`/`rejected` records are non-blocking; cleanup errors never reopen a write.
  }
}

type BulkRowDispatchOutcome =
  | {
      readonly kind: 'confirmed'
      readonly revision: string | undefined
      readonly message: string
      readonly staleView: boolean
    }
  | {
      readonly kind: 'rejected'
      readonly revision: string | undefined
      readonly message: string
      readonly notSent: boolean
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

function classifyBulkRowReply(reply: unknown): {
  readonly dispatch: DispatchResult<unknown>
  readonly status: JdeOutcomeStatus
  readonly message: string
} {
  const outcome = classifyJdeMutationOutcome(reply)
  if (outcome.status === 'success') {
    return {
      dispatch: { outcome: 'confirmed', output: reply, message: outcome.message },
      status: outcome.status,
      message: outcome.message,
    }
  }
  if (outcome.status === 'failure') {
    return {
      dispatch: { outcome: 'rejected', dispatch: 'sent', message: outcome.message },
      status: outcome.status,
      message: outcome.message,
    }
  }
  return {
    dispatch: { outcome: 'uncertain', message: outcome.message },
    status: outcome.status,
    message: outcome.message,
  }
}

async function dispatchQueryBulkRow(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  binding: OrchestrationBinding,
  row: Readonly<Record<string, unknown>>,
  myRun: number,
): Promise<BulkRowDispatchOutcome> {
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || e1 === undefined || myRun !== host.getRunSeq()) {
    return {
      kind: 'rejected',
      revision: undefined,
      message: 'Session changed before sending.',
      notSent: true,
      staleView: true,
    }
  }
  const resolvedInputs = resolveInputs(bulk.inputs, host.context(row))
  const payload = buildOrchestrationPayload(binding, resolvedInputs)
  const startedAt = host.env.now()
  try {
    const reply = await invokeBindingPayload(e1, binding, resolvedInputs, payload)
    const staleView = host.isDisposed() || myRun !== host.getRunSeq()
    const outcome = classifyJdeMutationOutcome(reply)
    if (!staleView) {
      host.setLastResponse(reply)
      host.recordActivity({
        orchestration: binding.name,
        label: bulk.label,
        mode: binding.mode,
        status: outcome.status,
        durationMs: Math.max(0, host.env.now() - startedAt),
        message: outcome.message,
        inputsSummary: summarizeInputs(resolvedInputs),
      })
    }
    if (outcome.status === 'success') {
      return { kind: 'confirmed', revision: undefined, message: outcome.message, staleView }
    }
    return {
      kind: 'rejected',
      revision: undefined,
      message: outcome.message,
      notSent: false,
      staleView,
    }
  } catch (caught: unknown) {
    const staleView = host.isDisposed() || myRun !== host.getRunSeq()
    const message = caught instanceof Error ? caught.message : String(caught)
    const status: JdeOutcomeStatus = caught instanceof OutcomeUnknownError ? 'unknown' : 'failure'
    if (!staleView) {
      host.recordActivity({
        orchestration: binding.name,
        label: bulk.label,
        mode: binding.mode,
        status,
        durationMs: Math.max(0, host.env.now() - startedAt),
        message,
        inputsSummary: summarizeInputs(resolvedInputs),
      })
    }
    return { kind: 'rejected', revision: undefined, message, notSent: false, staleView }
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
  readonly abortedBeforeSend: boolean
  readonly staleView: boolean
  readonly now: number
}): BulkRowDispatchOutcome {
  const { specId, ledgerPayload, effectResult, abortedBeforeSend, staleView, now } = options
  if (effectResult.outcome === 'confirmed') {
    return {
      kind: 'confirmed',
      revision: effectResult.record.revision,
      message: effectResult.message ?? 'OK',
      staleView,
    }
  }
  if (effectResult.outcome === 'rejected') {
    return {
      kind: 'rejected',
      revision: effectResult.record.revision,
      message: effectResult.message ?? 'EnterpriseOne rejected this row.',
      notSent: abortedBeforeSend,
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

async function dispatchDurableBulkRow(options: {
  readonly host: SessionControllerHost
  readonly store: JournalStore
  readonly specId: string
  readonly scopeKey: string
  readonly ownerIdentity: string
  readonly bulk: TableBulkActionSpec
  readonly binding: OrchestrationBinding
  readonly row: Readonly<Record<string, unknown>>
  readonly rowIndex: number
  readonly total: number
  readonly succeeded: number
  readonly failed: number
  readonly expectedRevision: string | undefined
  readonly myRun: number
}): Promise<BulkRowDispatchOutcome> {
  const {
    host,
    store,
    specId,
    scopeKey,
    ownerIdentity,
    bulk,
    binding,
    row,
    rowIndex,
    total,
    succeeded,
    failed,
    expectedRevision,
    myRun,
  } = options
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || e1 === undefined || myRun !== host.getRunSeq()) {
    return {
      kind: 'rejected',
      revision: expectedRevision,
      message: 'Session changed before sending.',
      notSent: true,
      staleView: true,
    }
  }
  const resolvedInputs = resolveInputs(bulk.inputs, host.context(row))
  const inputsSummary = summarizeInputs(resolvedInputs)
  const payload = buildOrchestrationPayload(binding, resolvedInputs)
  const ledgerPayload: BulkLedgerPayload = {
    ownerId: host.env.ownerId,
    ...(ownerIdentity !== '' ? { ownerIdentity } : {}),
    specId,
    label: bulk.label,
    total,
    completed: rowIndex + 1,
    succeeded,
    failed,
  }
  const startedAt = host.env.now()
  let abortedBeforeSend = false
  let capturedReply: unknown
  let hasReply = false
  try {
    const effectResult = await runDurableEffect<BulkLedgerPayload, unknown>({
      store,
      scopeKey,
      attemptId: createUniqueToken('bulk-row'),
      expectedRevision,
      payload: ledgerPayload,
      allowBestEffortMutations: host.env.mutationDurability === 'accept-best-effort',
      clock: host.env.now,
      createId: () => createUniqueToken('bl-rev'),
      isRejectedError: (error) => !(error instanceof OutcomeUnknownError),
      dispatch: async (): Promise<DispatchResult<unknown>> => {
        if (host.isDisposed() || myRun !== host.getRunSeq()) {
          abortedBeforeSend = true
          return {
            outcome: 'rejected',
            dispatch: 'not-sent',
            message: 'Session changed before sending.',
          }
        }
        const reply = await invokeBindingPayload(e1, binding, resolvedInputs, payload)
        capturedReply = reply
        hasReply = true
        return classifyBulkRowReply(reply).dispatch
      },
    })
    const staleView = host.isDisposed() || myRun !== host.getRunSeq()
    if (!abortedBeforeSend && !staleView) {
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
    }
    return projectDurableBulkEffectResult({
      specId,
      ledgerPayload,
      effectResult,
      abortedBeforeSend,
      staleView,
      now: host.env.now(),
    })
  } catch (caught: unknown) {
    const message = caught instanceof Error ? caught.message : String(caught)
    return { kind: 'blocked', message }
  }
}

async function finishBulkDone(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  total: number,
  succeeded: number,
  failed: number,
  outcomes: readonly BulkRowOutcome[],
  onSuccessClear?: () => void,
): Promise<void> {
  host.setBusy(false)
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
  if (failed === 0 && bulk.onSuccess && bulk.onSuccess.length > 0) {
    await host.runActions(bulk.onSuccess)
    if (host.getNotice() === undefined) {
      host.setNotice(notice)
      host.notify()
    }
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
  host.setBusy(false)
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
  host.setBusy(false)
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

interface BulkRunLoopState {
  succeeded: number
  failed: number
  lastSettledRevision: string | undefined
  readonly outcomes: BulkRowOutcome[]
}

async function handleBulkRowOutcome(options: {
  readonly host: SessionControllerHost
  readonly store: JournalStore
  readonly scopeKey: string
  readonly bulk: TableBulkActionSpec
  readonly row: Readonly<Record<string, unknown>>
  readonly rowIndex: number
  readonly total: number
  readonly myRun: number
  readonly res: BulkRowDispatchOutcome
  readonly state: BulkRunLoopState
}): Promise<'continue' | 'stop'> {
  const { host, store, scopeKey, bulk, row, rowIndex, total, myRun, res, state } = options
  if (res.kind === 'blocked') {
    await bestEffortClearBulkSettled(store, scopeKey, state.lastSettledRevision)
    if (!host.isDisposed() && myRun === host.getRunSeq()) {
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
    }
    return 'stop'
  }
  if (res.kind === 'uncertain') {
    state.outcomes.push({ rowIndex, row, status: 'unknown', message: res.message })
    if (!res.staleView) {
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
    }
    return 'stop'
  }
  state.lastSettledRevision = res.revision
  if (res.kind === 'confirmed') {
    state.succeeded += 1
    state.outcomes.push({ rowIndex, row, status: 'success', message: res.message })
    if (res.staleView) {
      await bestEffortClearBulkSettled(store, scopeKey, state.lastSettledRevision)
      return 'stop'
    }
    return 'continue'
  }
  if (res.notSent || res.staleView) {
    await bestEffortClearBulkSettled(store, scopeKey, state.lastSettledRevision)
    return 'stop'
  }
  state.failed += 1
  state.outcomes.push({ rowIndex, row, status: 'failure', message: res.message })
  return 'continue'
}

async function runLockedBulk(
  host: SessionControllerHost,
  specId: string,
  bulk: TableBulkActionSpec,
  binding: OrchestrationBinding,
  rows: readonly Readonly<Record<string, unknown>>[],
  onSuccessClear?: () => void,
): Promise<void> {
  const myRun = host.nextRunSeq()
  const store = createStackMutationJournalStore(host.env)
  const scopeKey = bulkLedgerScopeKey(specId)
  const ownerIdentity = host.getActiveHostIdentity()
  const state: BulkRunLoopState = {
    succeeded: 0,
    failed: 0,
    lastSettledRevision: undefined,
    outcomes: [],
  }
  host.setBusy(true)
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

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row === undefined) {
      continue
    }
    if (host.isDisposed() || myRun !== host.getRunSeq()) {
      await bestEffortClearBulkSettled(store, scopeKey, state.lastSettledRevision)
      return
    }
    const res =
      binding.mode === 'mutation'
        ? await dispatchDurableBulkRow({
            host,
            store,
            specId,
            scopeKey,
            ownerIdentity,
            bulk,
            binding,
            row,
            rowIndex: i,
            total: rows.length,
            succeeded: state.succeeded,
            failed: state.failed,
            expectedRevision: state.lastSettledRevision,
            myRun,
          })
        : await dispatchQueryBulkRow(host, bulk, binding, row, myRun)

    const next = await handleBulkRowOutcome({
      host,
      store,
      scopeKey,
      bulk,
      row,
      rowIndex: i,
      total: rows.length,
      myRun,
      res,
      state,
    })
    if (next === 'stop') {
      return
    }
    host.setBulkProgress({
      label: bulk.label,
      completed: i + 1,
      total: rows.length,
      succeeded: state.succeeded,
      failed: state.failed,
    })
    host.notify()
  }

  await bestEffortClearBulkSettled(store, scopeKey, state.lastSettledRevision)
  if (!host.isDisposed() && myRun === host.getRunSeq()) {
    await finishBulkDone(
      host,
      bulk,
      rows.length,
      state.succeeded,
      state.failed,
      state.outcomes,
      onSuccessClear,
    )
  }
}

export async function executeSessionBulk(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  binding: OrchestrationBinding,
  rows: readonly Readonly<Record<string, unknown>>[],
  onSuccessClear?: () => void,
): Promise<void> {
  const spec = host.getSpec()
  const specId = host.getActiveSpecId() || spec?.meta.id
  if (
    host.isDisposed() ||
    host.getEnterpriseOne() === undefined ||
    spec === undefined ||
    specId === undefined
  ) {
    return
  }
  if (binding.mode === 'mutation') {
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
    specId,
    async () => {
      let unacknowledged: BulkLedgerRecord | undefined
      try {
        unacknowledged = await readBulkLedgerAsync(specId, host.env)
      } catch (caught: unknown) {
        const detail = caught instanceof Error ? caught.message : String(caught)
        host.setNotice({
          status: 'failure',
          headline: `Could not verify previous batch state for ${bulk.label}`,
          guidance: `${detail} Nothing was sent to JD Edwards.`,
        })
        host.notify()
        return
      }
      if (unacknowledged !== undefined) {
        host.setRecoveredBulk(unacknowledged)
        host.setNotice({
          status: 'unknown',
          headline: 'Review previous batch before starting a new one',
          guidance:
            'An earlier batch stopped or was interrupted. Dismiss the recovery notice once you have checked JD Edwards.',
        })
        host.notify()
        return
      }
      host.transitionPhase({ type: 'START_BULK' })
      try {
        await host.withCloseGuard(true, () =>
          runLockedBulk(host, specId, bulk, binding, rows, onSuccessClear),
        )
      } finally {
        host.transitionPhase({ type: 'FINISH_BULK' })
      }
    },
    host.env,
  )
  if (lockResult.kind === 'busy') {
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
      run: () => executeSessionBulk(host, bulk, binding, rows, onSuccessClear),
    })
    return
  }
  void executeSessionBulk(host, bulk, binding, rows, onSuccessClear)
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
