import { JdeError } from '@tamesystems/jde-wire'

import { OrchestrationTimeoutError } from './errors.ts'
import { withDeadline } from './orchestration.ts'
import type {
  AISServiceOptions,
  OrchestrationClient,
  OrchestrationDispatchOptions,
  OrchestrationPayload,
} from './orchestration.ts'

// A timer bounds pending work. The synchronous check also covers preparation
// that held the event loop past the deadline, before the timer could run.
export function createDispatchDeadline(
  label: string,
  timeoutMs?: number,
): {
  check: () => void
  handOff: () => void
  handedOff: () => boolean
  close: () => void
  wait: <T>(request: Promise<T>) => Promise<T>
} {
  const deadline = timeoutMs === undefined ? Infinity : Date.now() + timeoutMs
  let sent = false
  let closed = false
  const close = () => {
    closed = true
  }
  const timeout = () => {
    close()
    return sent
      ? new OrchestrationTimeoutError(label, timeoutMs ?? 0)
      : new JdeError('network', {
          dispatch: 'not-sent',
          message: 'The request timed out before it could be sent.',
        })
  }
  const check = () => {
    if (closed || Date.now() >= deadline) {
      throw timeout()
    }
  }
  return {
    check,
    handOff() {
      check()
      sent = true
    },
    handedOff: () => sent,
    close,
    wait: (request) =>
      timeoutMs === undefined ? request : withDeadline(request, deadline - Date.now(), timeout),
  }
}

/**
 * Metadata passed to an `OrchestrationClientInterceptor` for every `invoke` or `callAISService`.
 *
 * @public
 */
export interface OrchestrationCallContext {
  readonly kind: 'orchestration' | 'service'
  readonly target: string
  readonly payload: unknown
  readonly serviceOptions?: AISServiceOptions | undefined
}

/**
 * Middleware function wrapping `OrchestrationClient.invoke` and `OrchestrationClient.callAISService`.
 *
 * @public
 */
export type OrchestrationClientInterceptor = (
  call: OrchestrationCallContext,
  next: () => Promise<unknown>,
) => Promise<unknown>

/**
 * Wraps an `OrchestrationClient` so `interceptor` observes or controls both `invoke` and `callAISService`.
 *
 * @public
 */
export function wrapOrchestrationClient(
  base: OrchestrationClient,
  interceptor: OrchestrationClientInterceptor,
): OrchestrationClient {
  const baseCallService = base.callAISService?.bind(base)
  const discover = base.discover?.bind(base)
  const capabilities = base.capabilities?.bind(base)
  const invokeWithFiles = base.invokeWithFiles?.bind(base)
  return {
    supportsDispatchBarrier: base.supportsDispatchBarrier,
    supportsResponseByteLimit: base.supportsResponseByteLimit,
    supportsOrchestrationVersion: base.supportsOrchestrationVersion,
    ...(discover && { discover }),
    ...(capabilities && { capabilities }),
    ...(invokeWithFiles && { invokeWithFiles }),
    invoke(
      orchestration: string,
      payload: OrchestrationPayload,
      options?: OrchestrationDispatchOptions,
    ): Promise<unknown> {
      return interceptor({ kind: 'orchestration', target: orchestration, payload }, () =>
        base.invoke(orchestration, payload, options),
      )
    },
    ...(baseCallService !== undefined
      ? {
          callAISService(
            service: string,
            payload: unknown,
            options?: AISServiceOptions,
          ): Promise<unknown> {
            return interceptor(
              { kind: 'service', target: service, payload, serviceOptions: options },
              () => baseCallService(service, payload, options),
            )
          },
        }
      : {}),
  }
}
