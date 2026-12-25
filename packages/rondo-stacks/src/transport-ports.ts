import { JdeConfigurationError } from '@tamesystems/jde-wire'
import {
  callAisFormService,
  CAPABILITIES_SERVICE,
  DATA_SERVICE,
  DISCOVER_SERVICE,
  FORM_SERVICE,
  JARGON_SERVICE,
  MEDIA_OBJECT_DOWNLOAD_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  MEDIA_OBJECT_TEXT_SERVICE,
  NOTIFICATIONS_SERVICE,
  REPORT_DOWNLOAD_SERVICE,
  REPORT_STATUS_SERVICE,
  SERVICE_VERSION_2,
  WATCHLIST_SERVICE,
  WIDGET_DISCOVERY_SERVICE,
  WIDGET_EXECUTE_SERVICE,
  type AisCapabilities,
  type AisFormServiceRequest,
  type AisFormServiceResult,
  type AISServiceOptions,
  type DiscoveredOrchestration,
  type OrchestrationClient,
  type OrchestrationPayload,
} from '@tamesystems/rondo-host'

// Compile-time & runtime read/write port split for EnterpriseOne transports (R6.4d-0).
// Read-only callers (`invokeQuery`, `jde-catalog` readers, `jde-roles`, `jde-metadata-facade`,
// `jde-health`, `alerts`) use `ReadOnlyOrchestrationClient`, which omits raw `invoke`,
// `callAISService`, and `invokeWithFiles` so mutating AIS calls fail at compile time.
// Durable remote writes flow exclusively through `packages/rondo-stacks/src/durable-write-capability.ts`.

const ALLOWED_READ_SERVICES: ReadonlySet<string> = new Set([
  DATA_SERVICE,
  DISCOVER_SERVICE,
  CAPABILITIES_SERVICE,
  JARGON_SERVICE,
  MEDIA_OBJECT_LIST_SERVICE,
  MEDIA_OBJECT_TEXT_SERVICE,
  MEDIA_OBJECT_DOWNLOAD_SERVICE,
  REPORT_STATUS_SERVICE,
  REPORT_DOWNLOAD_SERVICE,
  WATCHLIST_SERVICE,
  NOTIFICATIONS_SERVICE,
  WIDGET_DISCOVERY_SERVICE,
  WIDGET_EXECUTE_SERVICE,
  '/udc.ais',
])

/** Read-only Form Service request restricted at compile time to `formServiceAction: 'R'`. */
export interface ReadOnlyFormServiceRequest extends Omit<
  AisFormServiceRequest,
  'formServiceAction'
> {
  readonly formServiceAction: 'R'
}

/**
 * Compile-time read-only EnterpriseOne port exposing ONLY read operations.
 * Does NOT satisfy `OrchestrationClient`, so passing a `ReadOnlyOrchestrationClient` to
 * mutating servlet helpers (`addMediaObjectText`, `uploadMediaObjectFile`, `submitUbeReport`,
 * or mutating `callAisFormService`) is a TypeScript compile error.
 */
export interface ReadOnlyOrchestrationClient {
  readonly __readOnlyClientBrand: 'ReadOnlyOrchestrationClient'
  readonly hasServiceSupport: boolean
  invokeReadOrchestration(
    orchestration: string,
    payload: OrchestrationPayload,
    options?: { readonly beforeSend?: (() => void) | undefined },
  ): Promise<unknown>
  callDataService(payload: unknown, options?: AISServiceOptions): Promise<unknown>
  callReadFormService(request: ReadOnlyFormServiceRequest): Promise<AisFormServiceResult>
  callReadService(service: string, payload: unknown, options?: AISServiceOptions): Promise<unknown>
  discover?(): Promise<DiscoveredOrchestration[]>
  capabilities?(): Promise<AisCapabilities>
}

/** Narrowed read-only view of an `OrchestrationClient`. */
export function toReadOnlyClient(client: OrchestrationClient): ReadOnlyOrchestrationClient {
  const callService = client.callAISService?.bind(client)
  const discover = client.discover?.bind(client)
  const capabilities = client.capabilities?.bind(client)

  return {
    __readOnlyClientBrand: 'ReadOnlyOrchestrationClient',
    hasServiceSupport: callService !== undefined,
    invokeReadOrchestration(
      orchestration: string,
      payload: OrchestrationPayload,
      options?: { readonly beforeSend?: (() => void) | undefined },
    ): Promise<unknown> {
      if (options?.beforeSend !== undefined) {
        return client.invoke(orchestration, payload, {
          mode: 'read',
          beforeSend: options.beforeSend,
        })
      }
      return client.supportsDispatchBarrier === true
        ? client.invoke(orchestration, payload, { mode: 'read' })
        : client.invoke(orchestration, payload)
    },
    callDataService(payload: unknown, options?: AISServiceOptions): Promise<unknown> {
      if (callService === undefined) {
        return Promise.reject(
          new JdeConfigurationError(
            "This EnterpriseOne session can't read tables directly. Connect AIS to load live rows.",
            {
              domainCode: 'ais_data_service_unavailable',
              cause: 'AIS Data Service (/dataservice.ais) is not exposed in this environment.',
            },
          ),
        )
      }
      return callService(DATA_SERVICE, payload, {
        version: SERVICE_VERSION_2,
        ...options,
        mode: 'read',
      })
    },
    callReadFormService(request: ReadOnlyFormServiceRequest): Promise<AisFormServiceResult> {
      if ((request.formServiceAction as string) !== 'R') {
        return Promise.reject(
          new JdeConfigurationError(
            `Read-only Form Service port refused mutating action "${String(request.formServiceAction)}".`,
          ),
        )
      }
      return callAisFormService(client, request, { mode: 'read' })
    },
    callReadService(
      service: string,
      payload: unknown,
      options?: AISServiceOptions,
    ): Promise<unknown> {
      if (service === FORM_SERVICE) {
        return Promise.reject(
          new JdeConfigurationError(
            'Use callReadFormService() for read-only Form Service queries.',
          ),
        )
      }
      if (!ALLOWED_READ_SERVICES.has(service)) {
        return Promise.reject(
          new JdeConfigurationError(
            `Read-only AIS port refused non-allowlisted service "${service}".`,
          ),
        )
      }
      if (callService === undefined) {
        return Promise.reject(
          new JdeConfigurationError(`AIS ${service} is not exposed in this environment.`),
        )
      }
      return callService(service, payload, { ...options, mode: 'read' })
    },
    ...(discover !== undefined ? { discover: () => discover() } : {}),
    ...(capabilities !== undefined ? { capabilities: () => capabilities() } : {}),
  }
}
