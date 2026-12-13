import type {
  AISServiceOptions,
  OrchestrationClient,
  OrchestrationPayload,
} from './orchestration.ts'

// Uniform transport middleware for `OrchestrationClient`. Intercepts both `invoke` and
// `callAISService` so simulators, call logs, and smoke harnesses never silently bypass AIS v2/v3
// servlets (DataBrowse, UDCs, Form Service, Media Objects, UBEs).

export interface OrchestrationCallContext {
  readonly kind: 'orchestration' | 'service'
  readonly target: string
  readonly payload: unknown
  readonly serviceOptions?: AISServiceOptions | undefined
}

export type OrchestrationClientInterceptor = (
  call: OrchestrationCallContext,
  next: () => Promise<unknown>,
) => Promise<unknown>

/** Wraps an `OrchestrationClient` so `interceptor` observes/controls both `invoke` and `callAISService`. */
export function wrapOrchestrationClient(
  base: OrchestrationClient,
  interceptor: OrchestrationClientInterceptor,
): OrchestrationClient {
  const baseCallService = base.callAISService?.bind(base)
  return {
    ...base,
    invoke(orchestration: string, payload: OrchestrationPayload) {
      return interceptor({ kind: 'orchestration', target: orchestration, payload }, () =>
        base.invoke(orchestration, payload),
      )
    },
    ...(baseCallService !== undefined
      ? {
          callAISService(service: string, payload: unknown, options?: AISServiceOptions) {
            return interceptor(
              { kind: 'service', target: service, payload, serviceOptions: options },
              () => baseCallService(service, payload, options),
            )
          },
        }
      : {}),
  }
}
