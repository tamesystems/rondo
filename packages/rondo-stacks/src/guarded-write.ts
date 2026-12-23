import type { ClaimedAttempt, EffectAbortSignal } from '@tamesystems/durable-effects'
import type { JdeOutcomeStatus } from './classify.ts'
import type { DurableWriteIntent } from './durable-write-capability.ts'
import type { MutationCheckpointPayload } from './mutation-checkpoint-journal.ts'
import { createPreparedDispatchUnit, dispatchPreparedMutation } from './prepared-dispatch.ts'
import type { SessionControllerHost, SessionWorkTicket } from './session-controller-host.ts'

// Shared fail-closed JDE write pipeline for non-bulk session mutations (F00165 attachments,
// UBE batch submissions, email summaries). Enforces:
//   unified preflight gate -> PreparedDispatchUnit durable claim (`@tamesystems/durable-effects`) ->
//   close-guarded invoke -> positive-evidence classification -> settlement (unknown -> pending reconcile).

export interface GuardedWriteMetadata {
  readonly bindingKey: string
  readonly orchestration: string
  readonly label: string
  readonly mode: 'mutation' | 'query' | 'script' | 'app'
  readonly inputsSummary: string
  readonly failureHeadline: string
  readonly resolvedInputs?: Readonly<Record<string, unknown>> | undefined
  readonly mappedPayload?: unknown
  readonly intent?: DurableWriteIntent | undefined
  readonly baselineRows?: readonly Readonly<Record<string, unknown>>[] | undefined
}

export interface GuardedWriteOptions<T> extends GuardedWriteMetadata {
  readonly scopeKey?: string | ((ticket: SessionWorkTicket) => string | undefined) | undefined
  readonly isFresh?: (() => boolean) | undefined
  readonly invoke: (
    attempt: ClaimedAttempt<MutationCheckpointPayload>,
    ticket: SessionWorkTicket,
    signal?: EffectAbortSignal,
  ) => Promise<T>
  readonly classifyResult: (value: T) => {
    readonly status: JdeOutcomeStatus
    readonly message: string
  }
  readonly formatSuccessNotice?:
    | ((value: T, message: string) => { readonly headline: string; readonly guidance: string })
    | undefined
  readonly formatUncertainNotice?:
    | ((
        message: string,
        error: unknown,
      ) => { readonly headline: string; readonly guidance: string })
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
  await host.awaitHydration()
  if (host.isDisposed() || options.isFresh?.() === false) {
    return {
      ok: false,
      status: 'blocked',
      message: host.isDisposed() ? 'Session disposed.' : 'Session changed before action completed.',
    }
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
  const runResult = await host.runWork<GuardedWriteResult<T>>(
    'work',
    async (ticket) => {
      ticket.commit(() => {
        host.setNotice(undefined)
        host.notify()
      })

      const specId = ticket.scopeId.trim()
      const envelope = ticket.envelope
      if (specId === '' || envelope === undefined) {
        const message =
          'Active Stack scope and execution envelope are required before sending a JD Edwards write.'
        ticket.commit(() => {
          host.setNotice({
            status: 'failure',
            headline: `${options.label} blocked before sending`,
            guidance: message,
          })
          host.notify()
        })
        return { ok: false, status: 'blocked', message }
      }

      const scopeKey =
        typeof options.scopeKey === 'function' ? options.scopeKey(ticket) : options.scopeKey
      const unit = createPreparedDispatchUnit({
        ...(scopeKey !== undefined ? { scopeKey } : {}),
        specId,
        branchPlant: ticket.branchPlant,
        bindingKey: options.bindingKey,
        orchestration: options.orchestration,
        label: options.label,
        inputsSummary: options.inputsSummary,
        resolvedInputs: options.resolvedInputs ?? {},
        mappedPayload: options.mappedPayload ?? null,
        intent: options.intent,
        baselineRows: options.baselineRows,
        executionEnvelope: envelope,
        now: startedAt,
      })

      const result = await dispatchPreparedMutation<T>({
        unit,
        env: host.env,
        beforeSend: () => ticket.isCurrent(),
        send: (attempt, signal) =>
          host.withCloseGuard(true, () => options.invoke(attempt, ticket, signal)),
        classify: options.classifyResult,
      })

      if (result.outcome === 'blocked') {
        ticket.commit(() => {
          host.setNotice({
            status: 'failure',
            headline: `${options.label} blocked before sending`,
            guidance: result.message,
          })
          host.notify()
        })
        return { ok: false, status: 'blocked', message: result.message }
      }

      if (result.outcome === 'uncertain') {
        if (ticket.isCurrent()) {
          ticket.requireReconcile()
        }
        ticket.commit(() => {
          host.setPendingReconcile(result.checkpoint)
          recordWriteActivity(host, options, 'unknown', startedAt, result.message)
          const notice = options.formatUncertainNotice?.(result.message, result.error) ?? {
            headline: `${options.label} unconfirmed`,
            guidance:
              result.error !== undefined
                ? `${result.message} Verify in JD Edwards before retrying.`
                : result.message,
          }
          host.setNotice({ status: 'unknown', ...notice })
          host.notify()
        })
        return { ok: false, status: 'unknown', message: result.message }
      }

      if (result.outcome === 'rejected') {
        ticket.commit(() => {
          recordWriteActivity(host, options, 'failure', startedAt, result.message)
          host.setNotice({
            status: 'failure',
            headline: options.failureHeadline,
            guidance: result.message,
          })
          host.notify()
        })
        return { ok: false, status: 'failure', message: result.message }
      }

      const committed = ticket.commit(() => {
        recordWriteActivity(host, options, 'success', startedAt, result.message)
        if (options.formatSuccessNotice !== undefined) {
          const notice = options.formatSuccessNotice(result.value, result.message)
          host.setNotice({ status: 'success', ...notice })
        }
        host.notify()
        return true
      })
      if (committed !== true) {
        return {
          ok: false,
          status: 'blocked',
          message: 'Session changed before action completed.',
        }
      }
      return { ok: true, status: 'success', value: result.value, message: result.message }
    },
    {
      onRejected: () => ({
        ok: false,
        status: 'blocked',
        message: 'Session is busy or awaiting reconciliation.',
      }),
    },
  )

  return (
    runResult ?? {
      ok: false,
      status: 'blocked',
      message: 'Session is busy or awaiting reconciliation.',
    }
  )
}
