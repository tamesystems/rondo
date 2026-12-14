import { OutcomeUnknownError } from '@tamesystems/rondo-host'

import {
  clearBulkLedgerAsync,
  holdStackBulkLock,
  readBulkLedgerAsync,
  writeBulkLedgerAsync,
  type BulkLedgerRecord,
  type BulkRowOutcome,
} from './bulk-recovery.ts'
import { classifyJdeMutationOutcome, type JdeOutcomeStatus } from './classify.ts'
import { findBadQualityTagsForCall } from './ignition-tags.ts'
import { createUniqueToken } from './mutation-checkpoint-journal.ts'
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

// Internal Web Lock guarded bulk batch execution, interrupted-ledger recovery, and retry controller.

async function invokeBulkRow(
  host: SessionControllerHost,
  bulk: TableBulkActionSpec,
  binding: OrchestrationBinding,
  row: Readonly<Record<string, unknown>>,
  myRun: number,
): Promise<{ readonly status: JdeOutcomeStatus | 'stale'; readonly message: string }> {
  const e1 = host.getEnterpriseOne()
  if (host.isDisposed() || e1 === undefined) {
    return { status: 'stale', message: '' }
  }
  const resolvedInputs = resolveInputs(bulk.inputs, host.context(row))
  const payload = buildOrchestrationPayload(binding, resolvedInputs)
  const startedAt = host.env.now()
  try {
    const reply = await invokeBindingPayload(e1, binding, resolvedInputs, payload)
    if (host.isDisposed() || myRun !== host.getRunSeq()) {
      return { status: 'stale', message: '' }
    }
    host.setLastResponse(reply)
    const outcome = classifyJdeMutationOutcome(reply)
    host.recordActivity({
      orchestration: binding.name,
      label: bulk.label,
      mode: binding.mode,
      status: outcome.status,
      durationMs: Math.max(0, host.env.now() - startedAt),
      message: outcome.message,
      inputsSummary: summarizeInputs(resolvedInputs),
    })
    return { status: outcome.status, message: outcome.message }
  } catch (caught: unknown) {
    if (host.isDisposed() || myRun !== host.getRunSeq()) {
      return { status: 'stale', message: '' }
    }
    const message = caught instanceof Error ? caught.message : String(caught)
    const status: JdeOutcomeStatus = caught instanceof OutcomeUnknownError ? 'unknown' : 'failure'
    host.recordActivity({
      orchestration: binding.name,
      label: bulk.label,
      mode: binding.mode,
      status,
      durationMs: Math.max(0, host.env.now() - startedAt),
      message,
      inputsSummary: summarizeInputs(resolvedInputs),
    })
    return { status, message }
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

async function runLockedBulk(
  host: SessionControllerHost,
  specId: string,
  bulk: TableBulkActionSpec,
  binding: OrchestrationBinding,
  rows: readonly Readonly<Record<string, unknown>>[],
  onSuccessClear?: () => void,
): Promise<void> {
  const myRun = host.nextRunSeq()
  let succeeded = 0
  let failed = 0
  const outcomes: BulkRowOutcome[] = []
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
  const ownerIdentity = host.getActiveHostIdentity()
  await writeBulkLedgerAsync(
    {
      ownerId: host.env.ownerId,
      ...(ownerIdentity !== '' ? { ownerIdentity } : {}),
      specId,
      label: bulk.label,
      total: rows.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      status: 'running',
      message: 'Batch started.',
      updatedAt: host.env.now(),
    },
    host.env,
  )
  host.notify()

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row === undefined) {
      continue
    }
    if (host.isDisposed()) {
      return
    }
    const res = await invokeBulkRow(host, bulk, binding, row, myRun)
    if (host.isDisposed() || res.status === 'stale') {
      return
    }
    outcomes.push({ rowIndex: i, row, status: res.status, message: res.message })
    if (res.status === 'unknown') {
      const stoppedLedger: BulkLedgerRecord = {
        ownerId: host.env.ownerId,
        revision: createUniqueToken('bl'),
        ...(ownerIdentity !== '' ? { ownerIdentity } : {}),
        specId,
        label: bulk.label,
        total: rows.length,
        completed: i + 1,
        succeeded,
        failed,
        status: 'stopped',
        message: res.message,
        updatedAt: host.env.now(),
      }
      await writeBulkLedgerAsync(stoppedLedger, host.env)
      finishBulkStopped(
        host,
        bulk,
        i + 1,
        rows.length,
        succeeded,
        failed,
        res.message,
        outcomes,
        stoppedLedger,
      )
      return
    }
    if (res.status === 'success') {
      succeeded += 1
    } else {
      failed += 1
    }
    host.setBulkProgress({
      label: bulk.label,
      completed: i + 1,
      total: rows.length,
      succeeded,
      failed,
    })
    await writeBulkLedgerAsync(
      {
        ownerId: host.env.ownerId,
        specId,
        label: bulk.label,
        total: rows.length,
        completed: i + 1,
        succeeded,
        failed,
        status: 'running',
        message: `${i + 1} of ${rows.length} rows processed.`,
        updatedAt: host.env.now(),
      },
      host.env,
    )
    host.notify()
  }

  await clearBulkLedgerAsync(specId, host.env)
  await finishBulkDone(host, bulk, rows.length, succeeded, failed, outcomes, onSuccessClear)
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
      const unacknowledged = await readBulkLedgerAsync(specId, host.env)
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
