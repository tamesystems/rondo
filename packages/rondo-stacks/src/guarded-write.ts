import { OutcomeUnknownError } from '@tamesystems/rondo-host'

import {
  clearMutationCheckpointAsync,
  writeMutationCheckpointAsync,
  type MutationCheckpoint,
} from './bulk-recovery.ts'
import type { JdeOutcomeStatus } from './classify.ts'
import type { SessionControllerHost } from './session-controller-host.ts'

// Shared fail-closed JDE write pipeline for non-bulk session mutations (F00165 attachments,
// UBE batch submissions, email summaries). Enforces:
//   unified preflight gate -> durable pre-dispatch checkpoint -> close-guarded invoke ->
//   positive-evidence classification -> settlement (unknown -> pending reconcile inbox).

export interface GuardedWriteMetadata {
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly mode: 'mutation' | 'query' | 'script'
  readonly inputsSummary: string
  readonly failureHeadline: string
}

export interface GuardedWriteOptions<T> extends GuardedWriteMetadata {
  readonly invoke: () => Promise<T>
  readonly classifyResult?:
    | ((value: T) => { readonly status: JdeOutcomeStatus; readonly message: string })
    | undefined
  readonly formatSuccessNotice?:
    | ((value: T, message: string) => { readonly headline: string; readonly guidance: string })
    | undefined
}

export type GuardedWriteResult<T> =
  | { readonly ok: true; readonly status: 'success'; readonly value: T; readonly message: string }
  | {
      readonly ok: false
      readonly status: 'blocked' | 'failure' | 'unknown'
      readonly message: string
    }

function buildCheckpoint(
  host: SessionControllerHost,
  options: GuardedWriteMetadata,
  status: 'in-flight' | 'unknown',
  message: string,
): MutationCheckpoint {
  const ownerIdentity = host.getActiveHostIdentity()
  return {
    specId: host.getActiveSpecId(),
    ...(ownerIdentity !== '' ? { ownerIdentity } : {}),
    bindingKey: options.bindingKey,
    orchestration: options.orchestration,
    label: options.label,
    inputsSummary: options.inputsSummary,
    status,
    message,
    updatedAt: host.env.now(),
  }
}

async function persistUnknownOutcome(
  host: SessionControllerHost,
  options: GuardedWriteMetadata,
  message: string,
): Promise<void> {
  const unknownRecord = buildCheckpoint(host, options, 'unknown', message)
  if (host.getActiveSpecId() !== '') {
    try {
      await writeMutationCheckpointAsync(unknownRecord, host.env)
    } catch {
      // Pre-dispatch checkpoint remains in storage; enforce reconcile gate in memory immediately.
    }
  }
  host.setPendingReconcile(unknownRecord)
  host.transitionPhase({ type: 'REQUIRE_RECONCILE' })
}

async function clearOwnedCheckpoint(host: SessionControllerHost): Promise<void> {
  const specId = host.getActiveSpecId()
  if (specId !== '') {
    await clearMutationCheckpointAsync(specId, host.env)
  }
}

function recordWriteActivity(
  host: SessionControllerHost,
  options: GuardedWriteMetadata,
  status: JdeOutcomeStatus,
  startedAt: number,
  message: string,
): void {
  host.recordActivity({
    orchestration: options.orchestration,
    label: options.label,
    mode: options.mode,
    status,
    durationMs: Math.max(0, host.env.now() - startedAt),
    message,
    inputsSummary: options.inputsSummary,
  })
}

async function handleThrownWriteError<T>(
  host: SessionControllerHost,
  options: GuardedWriteOptions<T>,
  startedAt: number,
  caught: unknown,
): Promise<GuardedWriteResult<T>> {
  const isUnknown = caught instanceof OutcomeUnknownError
  const status: JdeOutcomeStatus = isUnknown ? 'unknown' : 'failure'
  const message = caught instanceof Error ? caught.message : String(caught)
  if (isUnknown) {
    await persistUnknownOutcome(host, options, message)
  } else {
    await clearOwnedCheckpoint(host)
    host.transitionPhase({ type: 'FINISH_WORK' })
  }
  recordWriteActivity(host, options, status, startedAt, message)
  host.setBusy(false)
  host.setNotice({
    status,
    headline: isUnknown ? `${options.label} unconfirmed` : options.failureHeadline,
    guidance: isUnknown ? `${message} Verify in JD Edwards before retrying.` : message,
  })
  host.notify()
  return { ok: false, status, message }
}

/**
 * Executes a single JDE write through the unified fail-closed checkpoint & reconciliation pipeline.
 */
export async function dispatchGuardedJdeWrite<T>(
  host: SessionControllerHost,
  options: GuardedWriteOptions<T>,
): Promise<GuardedWriteResult<T>> {
  if (host.isDisposed()) {
    return { ok: false, status: 'blocked', message: 'Session disposed.' }
  }
  if (
    !host.preflightMutationGate({
      label: options.label,
      orchestration: options.orchestration,
      mode: options.mode,
      inputsSummary: options.inputsSummary,
    })
  ) {
    return { ok: false, status: 'blocked', message: 'Blocked by safety gate.' }
  }

  const startedAt = host.env.now()
  host.setBusy(true)
  host.transitionPhase({ type: 'START_WORK' })
  host.setNotice(undefined)
  host.notify()

  if (host.getActiveSpecId() !== '') {
    const preflightCheckpoint = buildCheckpoint(
      host,
      options,
      'in-flight',
      'Waiting for EnterpriseOne to confirm this update.',
    )
    try {
      await writeMutationCheckpointAsync(preflightCheckpoint, host.env)
    } catch (caught: unknown) {
      const guidance = caught instanceof Error ? caught.message : String(caught)
      host.setBusy(false)
      host.transitionPhase({ type: 'FINISH_WORK' })
      host.setNotice({
        status: 'failure',
        headline: `${options.label} blocked before sending`,
        guidance,
      })
      host.notify()
      return { ok: false, status: 'blocked', message: guidance }
    }
  }

  let value: T
  try {
    value = await host.withCloseGuard(true, options.invoke)
  } catch (caught: unknown) {
    return handleThrownWriteError(host, options, startedAt, caught)
  }

  const classified = options.classifyResult?.(value) ?? {
    status: 'success' as const,
    message: 'OK',
  }
  if (classified.status === 'unknown') {
    await persistUnknownOutcome(host, options, classified.message)
    recordWriteActivity(host, options, 'unknown', startedAt, classified.message)
    host.setBusy(false)
    host.setNotice({
      status: 'unknown',
      headline: `${options.label} unconfirmed`,
      guidance: classified.message,
    })
    host.notify()
    return { ok: false, status: 'unknown', message: classified.message }
  }
  if (classified.status === 'failure') {
    await clearOwnedCheckpoint(host)
    recordWriteActivity(host, options, 'failure', startedAt, classified.message)
    host.setBusy(false)
    host.transitionPhase({ type: 'FINISH_WORK' })
    host.setNotice({
      status: 'failure',
      headline: options.failureHeadline,
      guidance: classified.message,
    })
    host.notify()
    return { ok: false, status: 'failure', message: classified.message }
  }

  await clearOwnedCheckpoint(host)
  recordWriteActivity(host, options, 'success', startedAt, classified.message)
  host.setBusy(false)
  host.transitionPhase({ type: 'FINISH_WORK' })
  if (options.formatSuccessNotice !== undefined) {
    const notice = options.formatSuccessNotice(value, classified.message)
    host.setNotice({ status: 'success', ...notice })
  }
  host.notify()
  return { ok: true, status: 'success', value, message: classified.message }
}
