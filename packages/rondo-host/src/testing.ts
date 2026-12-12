import {
  parseCapabilitiesResponse,
  parseDiscoverResponse,
  type AISCapabilities,
  type DiscoveredOrchestration,
} from './discover.ts'
import type { EnterpriseOneHost } from './host-client.ts'
import type {
  AISServiceOptions,
  OrchestrationClient,
  OrchestrationPayload,
} from './orchestration.ts'

// Reusable EnterpriseOne test and dev doubles shared across Classic Pages.
// Kept behind `@tamesystems/rondo-host/testing` so production code cannot accidentally import them.

export interface RecordedCall {
  readonly orchestration: string
  readonly payload: OrchestrationPayload
}

export type FakeHandler = (call: RecordedCall) => unknown

export interface FakeClientOptions {
  readonly discovered?: readonly DiscoveredOrchestration[] | undefined
  readonly capabilities?: AISCapabilities | undefined
  readonly serviceHandler?:
    | ((service: string, payload: unknown, options?: AISServiceOptions) => unknown)
    | undefined
}

/** Controlled `OrchestrationClient` double that records every invocation. */
export function createFakeOrchestrationClient(
  handler: FakeHandler,
  options: FakeClientOptions = {},
) {
  const calls: RecordedCall[] = []
  const client: OrchestrationClient = {
    async invoke(orchestration, payload) {
      const call = { orchestration, payload }
      calls.push(call)
      return handler(call)
    },
    ...(options.serviceHandler === undefined
      ? {}
      : {
          async callAISService(service, payload, serviceOptions) {
            return options.serviceHandler?.(service, payload, serviceOptions)
          },
        }),
    ...(options.discovered === undefined
      ? {}
      : {
          async discover() {
            return [...(options.discovered ?? [])]
          },
        }),
    ...(options.capabilities === undefined
      ? {}
      : {
          async capabilities() {
            return options.capabilities ?? { capabilities: [] }
          },
        }),
  }
  return { client, calls }
}

/** What AIS sends for a data-browse form holding these rows. */
export function browseResponse(form: string, rowset: unknown[]) {
  return { ServiceRequest1: { [form]: { data: { gridData: { rowset } } } } }
}

export type HostCallback = (response: unknown) => void

export interface FakeHostOptions {
  readonly userId?: string
  readonly userName?: string
  readonly environment?: string
  readonly userInfo?: Readonly<Record<string, unknown>> | undefined
  readonly respond?: (callback: HostCallback, orchestration: string, payload: unknown) => void
  readonly respondService?: (
    callback: HostCallback,
    service: string,
    payload: unknown,
    version?: string,
    method?: string,
    path?: readonly string[] | null,
  ) => void
  readonly respondFiles?: (
    callback: HostCallback,
    orchestration: string,
    payload: unknown,
    files: readonly File[] | null,
    isDownload: boolean,
  ) => void
  readonly enableRunE1App?: boolean | undefined
  readonly enableRunE1UBE?: boolean | undefined
  readonly enableLaunchE1Page?: boolean | undefined
}

export interface RecordedServiceCall {
  readonly service: string
  readonly payload: unknown
  readonly version?: string | undefined
  readonly method?: string | undefined
  readonly path?: readonly string[] | null | undefined
}

export interface RecordedAppLaunch {
  readonly appId: string
  readonly formId: string
  readonly version: string
  readonly menuSysCode: string
  readonly taskName: string
  readonly formDSTmpl: string
  readonly formDSData: string
  readonly mode: number | undefined
}

export interface RecordedUbeLaunch {
  readonly ubeId: string
  readonly launchAction: string
  readonly version: string
  readonly promptPO: string
}

function buildFakeProxy(
  options: FakeHostOptions,
  calls: unknown[][],
  serviceCalls: RecordedServiceCall[],
): EnterpriseOneHost['AISProxy'] {
  const respond = options.respond ?? ((callback: HostCallback) => callback({}))
  const proxy: EnterpriseOneHost['AISProxy'] = {
    callOrchestration(...args: [string, unknown, HostCallback, ...unknown[]]) {
      calls.push(args.filter((arg) => typeof arg !== 'function'))
      respond(args[2], args[0], args[1])
    },
  }
  if (options.respondService !== undefined) {
    const respondService = options.respondService
    proxy.callService = (input, service, callback, version, method, path) => {
      serviceCalls.push({ service, payload: input, version, method, path })
      respondService(callback, service, input, version, method, path)
    }
  }
  if (options.respondFiles !== undefined) {
    const respondFiles = options.respondFiles
    proxy.callOrchestrationHandleFiles = (input, files, isDownload, orchestration, callback) => {
      respondFiles(callback, orchestration, input, files, isDownload)
    }
  }
  return proxy
}

function buildFakeLaunchers(
  options: FakeHostOptions,
  appLaunches: RecordedAppLaunch[],
  ubeLaunches: RecordedUbeLaunch[],
  pageLaunches: { readonly pageKey: string; readonly pageNav: string }[],
): Partial<EnterpriseOneHost> {
  const out: Record<string, unknown> = {}
  if (options.enableRunE1App === true) {
    out.runE1App = (
      appId: string,
      formId: string,
      version: string,
      menuSysCode: string,
      taskName: string,
      formDSTmpl: string,
      formDSData: string,
      mode?: number,
    ) => {
      appLaunches.push({
        appId,
        formId,
        version,
        menuSysCode,
        taskName,
        formDSTmpl,
        formDSData,
        mode,
      })
    }
  }
  if (options.enableRunE1UBE === true) {
    out.runE1UBE = (ubeId: string, launchAction: string, version: string, promptPO: string) => {
      ubeLaunches.push({ ubeId, launchAction, version, promptPO })
    }
  }
  if (options.enableLaunchE1Page === true) {
    out.launchE1Page = (pageKey: string, pageNav: string) => {
      pageLaunches.push({ pageKey, pageNav })
    }
  }
  return out as Partial<EnterpriseOneHost>
}

/** A fake EnterpriseOne top window (`top.AISProxy` + identity getters) matching live Tools 9.2.26.2. */
export function createFakeHost(options: FakeHostOptions = {}) {
  const { userId = 'USER1', userName = 'User One', environment = 'JPD920', userInfo } = options
  const calls: unknown[][] = []
  const serviceCalls: RecordedServiceCall[] = []
  const appLaunches: RecordedAppLaunch[] = []
  const ubeLaunches: RecordedUbeLaunch[] = []
  const pageLaunches: { readonly pageKey: string; readonly pageNav: string }[] = []

  const host: EnterpriseOneHost & {
    getUserId: () => unknown
    getUserInfo?: unknown
    getUserName?: unknown
    getEnvironment?: unknown
    runE1App?: unknown
    runE1UBE?: unknown
    launchE1Page?: unknown
  } = {
    AISProxy: buildFakeProxy(options, calls, serviceCalls),
    getUserId: () => userId,
    getUserName: () => userName,
    getEnvironment: () => environment,
    ...(userInfo === undefined ? {} : { getUserInfo: () => ({ ...userInfo }) }),
    ...buildFakeLaunchers(options, appLaunches, ubeLaunches, pageLaunches),
  }
  return {
    host,
    calls,
    serviceCalls,
    appLaunches,
    ubeLaunches,
    pageLaunches,
    parseDiscoverResponse,
    parseCapabilitiesResponse,
  }
}

/** A page's own `window`, embedded inside the given `top` window. */
export function embeddedWindow(top: unknown): Window {
  return { top } as unknown as Window
}
