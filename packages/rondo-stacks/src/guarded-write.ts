import type { JdeOutcomeStatus } from './classify.ts'
import { createPreparedDispatchUnit, dispatchPreparedMutation } from './prepared-dispatch.ts'
import type { SessionControllerHost } from './session-controller-host.ts'

// Shared fail-closed JDE write pipeline for non-bulk session mutations (F00165 attachments,
// UBE batch submissions, email summaries). Enforces:
//   unified preflight gate -> PreparedDispatchUnit durable claim (`@tamesystems/durable-effects`) ->
//   close-guarded invoke -> positive-evidence classification -> settlement (unknown -> pending reconcile).

export interface GuardedWriteMetadata {
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly mode: 'mutation' | 'query' | 'script'
  readonly inputsSummary: string
  readonly failureHeadline: string
  readonly resolvedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly mappedPayload?: unknown
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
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

async function runUnscopedGuardedWrite<T>(
  host: SessionControllerHost,
  options: GuardedWriteOptions<T>,
  startedAt: number,
): Promise<GuardedWriteResult<T>> {
  try {
    const value = await host.withCloseGuard(true, options.invoke)
    const classified = options.classifyResult?.(value) ?? { status: 'success', message: 'OK' }
    recordWriteActivity(host, options, classified.status, startedAt, classified.message)
    host.setBusy(false)
    host.transitionPhase({
      type: classified.status === 'unknown' ? 'REQUIRE_RECONCILE' : 'FINISH_WORK',
    })
    if (classified.status === 'success') {
      if (options.formatSuccessNotice !== undefined) {
        host.setNotice({
          status: 'success',
          ...options.formatSuccessNotice(value, classified.message),
        })
      }
      host.notify()
      return { ok: true, status: 'success', value, message: classified.message }
    }
    host.setNotice({
      status: classified.status,
      headline:
        classified.status === 'unknown' ? `${options.label} unconfirmed` : options.failureHeadline,
      guidance: classified.message,
    })
    host.notify()
    return { ok: false, status: classified.status, message: classified.message }
  } catch (caught: unknown) {
    const message = caught instanceof Error ? caught.message : String(caught)
    recordWriteActivity(host, options, 'failure', startedAt, message)
    host.setBusy(false)
    host.transitionPhase({ type: 'FINISH_WORK' })
    host.setNotice({ status: 'failure', headline: options.failureHeadline, guidance: message })
    host.notify()
    return { ok: false, status: 'failure', message }
  }
}

/**
 * Executes a single JDE write through the unified fail-closed prepared-dispatch & durable kernel pipeline.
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

  const specId = host.getActiveSpecId()
  if (specId === '') {
    return runUnscopedGuardedWrite(host, options, startedAt)
  }

  const unit = createPreparedDispatchUnit({
    specId,
    bindingKey: options.bindingKey,
    orchestration: options.orchestration,
    label: options.label,
    inputsSummary: options.inputsSummary,
    resolvedInputs: options.resolvedInputs ?? {},
    mappedPayload: options.mappedPayload ?? null,
    baselineRows: options.baselineRows,
    ownerIdentity: host.getActiveHostIdentity(),
    now: startedAt,
  })

  const result = await dispatchPreparedMutation<T>({
    unit,
    env: host.env,
    send: () => host.withCloseGuard(true, options.invoke),
    classify: (value) =>
      options.classifyResult?.(value) ?? { status: 'success' as const, message: 'OK' },
  })

  if (result.outcome === 'blocked') {
    host.setBusy(false)
    host.transitionPhase({ type: 'FINISH_WORK' })
    host.setNotice({
      status: 'failure',
      headline: `${options.label} blocked before sending`,
      guidance: result.message,
    })
    host.notify()
    return { ok: false, status: 'blocked', message: result.message }
  }

  if (result.outcome === 'uncertain') {
    host.setPendingReconcile(result.checkpoint)
    host.transitionPhase({ type: 'REQUIRE_RECONCILE' })
    recordWriteActivity(host, options, 'unknown', startedAt, result.message)
    host.setBusy(false)
    host.setNotice({
      status: 'unknown',
      headline: `${options.label} unconfirmed`,
      guidance:
        result.error !== undefined
          ? `${result.message} Verify in JD Edwards before retrying.`
          : result.message,
    })
    host.notify()
    return { ok: false, status: 'unknown', message: result.message }
  }

  if (result.outcome === 'rejected') {
    recordWriteActivity(host, options, 'failure', startedAt, result.message)
    host.setBusy(false)
    host.transitionPhase({ type: 'FINISH_WORK' })
    host.setNotice({
      status: 'failure',
      headline: options.failureHeadline,
      guidance: result.message,
    })
    host.notify()
    return { ok: false, status: 'failure', message: result.message }
  }

  recordWriteActivity(host, options, 'success', startedAt, result.message)
  host.setBusy(false)
  host.transitionPhase({ type: 'FINISH_WORK' })
  if (options.formatSuccessNotice !== undefined) {
    const notice = options.formatSuccessNotice(result.value, result.message)
    host.setNotice({ status: 'success', ...notice })
  }
  host.notify()
  return { ok: true, status: 'success', value: result.value, message: result.message }
}
