import type {
  AISServiceOptions,
  OrchestrationClient,
  OrchestrationDispatchOptions,
  OrchestrationPayload,
} from './orchestration.ts'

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
  return {
    ...base,
    supportsOrchestrationVersion: undefined,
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
