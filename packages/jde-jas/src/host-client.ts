import {
  AisSessionExpiredError,
  DEFAULT_TIMEOUT_MS,
  describeError,
  outcomeUnknown,
  parseResponse,
  withTimeout,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type BinaryFileLike,
  type EnterpriseOne,
  type OrchestrationClient,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
} from '@tamesystems/jde-ais'
import { DATA_SERVICE } from '@tamesystems/jde-ais/data-service'
import {
  CAPABILITIES_SERVICE,
  DISCOVER_SERVICE,
  parseCapabilitiesResponse,
  parseDiscoverResponse,
  SERVICE_VERSION_2,
  SERVICE_VERSION_3,
} from '@tamesystems/jde-ais/discover'
import { isInvalidAisTokenReply, JdeConfigurationError } from '@tamesystems/jde-wire'

import { buildShellCapabilities } from './shell-capabilities.ts'
import type {
  AISServiceCallback,
  AISServiceCaller,
  ConnectHostOptions,
  EnterpriseOneHost,
  PageHelperWindow,
} from './types.ts'
import { readEnterpriseUser } from './user-profile.ts'
import { findHost, isEnterpriseOneHost, isPlainRecord, readDefaultBrowserWindow } from './window.ts'

// EnterpriseOne exposes its session and AIS proxy on the top window of the JAS page that embeds
// a Classic Page. Oracle's e1pagehelper.js wraps these calls; we call `top.AISProxy` and shell
// helpers directly so pages stay standalone without loading `e1pagehelper.js`, requiring same-origin
// hosting with the JAS server. Verified against Tools 9.2.26.2.

const LEGACY_DATA_SERVICE = '/v2/dataservice'

/** Shallow-clones plain object payloads because `top.AISProxy.callService` mutates `input` in place. */
function clonePayload<T>(payload: T): T {
  return isPlainRecord(payload) ? ({ ...payload } as T) : payload
}

interface ResolvedServiceCall {
  readonly service: string
  readonly version: string | undefined
  readonly method: string | undefined
  readonly path: readonly string[] | undefined
}

function normalizeServiceCall(
  service: string,
  options: AISServiceOptions | undefined,
): ResolvedServiceCall {
  if (service === LEGACY_DATA_SERVICE) {
    return {
      service: DATA_SERVICE,
      version: options?.version ?? SERVICE_VERSION_2,
      method: options?.method,
      path: options?.path,
    }
  }
  return {
    service,
    version: options?.version,
    method: options?.method,
    path: options?.path,
  }
}

type VersionedServiceBridge = (
  input: unknown,
  service: string,
  callback: AISServiceCallback,
  options?: AISServiceOptions,
) => void

function makeHelperCaller(receiver: {
  callAISService?: unknown
  callAISServiceV2?: unknown
  callAISServiceV3?: unknown
}): VersionedServiceBridge {
  const base = receiver.callAISService as AISServiceCaller
  const v2 =
    typeof receiver.callAISServiceV2 === 'function'
      ? (receiver.callAISServiceV2 as AISServiceCaller)
      : undefined
  const v3 =
    typeof receiver.callAISServiceV3 === 'function'
      ? (receiver.callAISServiceV3 as AISServiceCaller)
      : undefined
  return (input, service, cb, options) => {
    const resolved = normalizeServiceCall(service, options)
    const safeInput = clonePayload(input)
    if (resolved.version === SERVICE_VERSION_2 && v2 !== undefined) {
      v2.call(receiver, safeInput, resolved.service, cb)
      return
    }
    if (resolved.version === SERVICE_VERSION_3 && v3 !== undefined) {
      v3.call(receiver, safeInput, resolved.service, cb)
      return
    }
    base.call(receiver, safeInput, resolved.service, cb)
  }
}

function resolveServiceCaller(
  host: EnterpriseOneHost,
  pageWindow: PageHelperWindow | undefined,
): { readonly call: VersionedServiceBridge; readonly discoverService: string } | undefined {
  const discoverService =
    typeof pageWindow?.DISCOVER_SERVICE === 'string' && pageWindow.DISCOVER_SERVICE.trim() !== ''
      ? pageWindow.DISCOVER_SERVICE
      : DISCOVER_SERVICE
  const nativeCallService =
    typeof host.AISProxy.callService === 'function' ? host.AISProxy.callService : undefined
  if (typeof pageWindow?.callAISService === 'function') {
    const helperCall = makeHelperCaller(pageWindow)
    return {
      call: (input, service, cb, options) => {
        // `e1pagehelper.js` `callAISService` drops explicit `method` (GET) and `path` options;
        // delegate those directly to `top.AISProxy.callService` when present.
        if (
          nativeCallService !== undefined &&
          (options?.method !== undefined || options?.path !== undefined)
        ) {
          const resolved = normalizeServiceCall(service, options)
          nativeCallService.call(
            host.AISProxy,
            clonePayload(input),
            resolved.service,
            cb,
            resolved.version,
            resolved.method,
            resolved.path,
          )
          return
        }
        helperCall(input, service, cb, options)
      },
      discoverService,
    }
  }
  if (nativeCallService !== undefined) {
    return {
      call: (input, service, cb, options) => {
        const resolved = normalizeServiceCall(service, options)
        nativeCallService.call(
          host.AISProxy,
          clonePayload(input),
          resolved.service,
          cb,
          resolved.version,
          resolved.method,
          resolved.path,
        )
      },
      discoverService,
    }
  }
  if (typeof host.callAISService === 'function') {
    return { call: makeHelperCaller(host), discoverService }
  }
  if (typeof host.AISProxy.callAISService === 'function') {
    const fn = host.AISProxy.callAISService
    return {
      call: (input, service, cb, options) => {
        const resolved = normalizeServiceCall(service, options)
        fn.call(host.AISProxy, clonePayload(input), resolved.service, cb)
      },
      discoverService,
    }
  }
  return undefined
}

function isSsoSignInResponse(host: EnterpriseOneHost, response: unknown): boolean {
  if (typeof response !== 'string' || typeof host.CheckForOracleSSOLoginPage !== 'function') {
    return false
  }
  try {
    return Boolean(
      (host.CheckForOracleSSOLoginPage as (text: string) => unknown).call(host, response),
    )
  } catch {
    return false
  }
}

/**
 * Decodes a raw `AISProxy` callback payload verbatim without fabricating HTTP status codes or
 * synthetic business acknowledgements.
 *
 * - Oracle SSO HTML redirects settle as `OutcomeUnknownError`.
 * - Unreadable or oversized strings settle as `OutcomeUnknownError`.
 * - Explicit AIS invalid-token JSON envelopes reject with `AisSessionExpiredError` (with
 *   `status: undefined` because JAS callbacks do not expose HTTP status codes).
 * - All other parsed replies (including `{}`) are returned verbatim for downstream classification.
 */
function decodeHostResponse(host: EnterpriseOneHost, label: string, response: unknown): unknown {
  if (isSsoSignInResponse(host, response)) {
    throw outcomeUnknown(
      `Your EnterpriseOne session appears to have expired while calling ${label}. Sign in again and verify EnterpriseOne.`,
    )
  }
  let parsed: unknown
  try {
    parsed = parseResponse(response)
  } catch (error: unknown) {
    throw outcomeUnknown(`Unreadable response from ${label}.`, error)
  }
  if (isInvalidAisTokenReply(parsed)) {
    throw new AisSessionExpiredError(
      'Your EnterpriseOne session token is no longer valid. Sign in again.',
    )
  }
  return parsed
}

function invokeService(
  host: EnterpriseOneHost,
  caller: VersionedServiceBridge,
  service: string,
  payload: unknown,
  timeoutMs: number,
  options?: AISServiceOptions,
): Promise<unknown> {
  // Run synchronous final dispatch authority check right before Classic Page host handoff.
  options?.beforeSend?.()
  const call = new Promise<unknown>((resolve, reject) => {
    try {
      caller(
        payload,
        service,
        (response) => {
          try {
            resolve(decodeHostResponse(host, service, response))
          } catch (error: unknown) {
            reject(error)
          }
        },
        options,
      )
    } catch (error: unknown) {
      console.error('EnterpriseOne: the AIS service call failed.', describeError(error))
      reject(outcomeUnknown(`EnterpriseOne couldn’t call ${service}.`, error))
    }
  })
  return withTimeout(call, service, timeoutMs)
}

function buildFilesInvoker(
  host: EnterpriseOneHost,
  timeoutMs: number,
): NonNullable<OrchestrationClient['invokeWithFiles']> | undefined {
  const fn = host.AISProxy.callOrchestrationHandleFiles
  if (typeof fn !== 'function') {
    return undefined
  }
  return (
    orchestration: string,
    payload: OrchestrationPayload,
    files: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
    options?: OrchestrationFileOptions,
  ) => {
    const cloned = clonePayload(payload)
    // Run synchronous final dispatch authority check right before Classic Page host handoff.
    options?.beforeSend?.()
    const call = new Promise<unknown>((resolve, reject) => {
      try {
        fn.call(
          host.AISProxy,
          cloned,
          files,
          options?.isDownload ?? false,
          orchestration,
          (response) => {
            try {
              resolve(decodeHostResponse(host, orchestration, response))
            } catch (error: unknown) {
              reject(error)
            }
          },
        )
      } catch (error: unknown) {
        console.error('EnterpriseOne: file orchestration call failed.', describeError(error))
        reject(outcomeUnknown(`EnterpriseOne couldn’t send files to ${orchestration}.`, error))
      }
    })
    return withTimeout(call, orchestration, timeoutMs)
  }
}

function resolveConnectionInputs(
  hostOrOptions: EnterpriseOneHost | ConnectHostOptions | undefined,
  maybeOptions: ConnectHostOptions | undefined,
): {
  readonly host: EnterpriseOneHost
  readonly options: ConnectHostOptions
  readonly pageWindow: PageHelperWindow | undefined
} {
  if (maybeOptions !== undefined || isEnterpriseOneHost(hostOrOptions)) {
    const host = hostOrOptions as EnterpriseOneHost
    const options = maybeOptions ?? {}
    const pageWindow =
      'pageWindow' in options
        ? options.pageWindow
        : (options.hostWindow ?? readDefaultBrowserWindow())
    return { host, options, pageWindow }
  }
  const options: ConnectHostOptions = hostOrOptions ?? {}
  const host = findHost(options.hostWindow)
  if (host === undefined) {
    throw new JdeConfigurationError(
      'EnterpriseOne host window was not found. Ensure this page is embedded in JD Edwards EnterpriseOne or pass hostWindow.',
    )
  }
  const pageWindow =
    'pageWindow' in options
      ? options.pageWindow
      : (options.hostWindow ?? readDefaultBrowserWindow())
  return { host, options, pageWindow }
}

/**
 * Connects to an EnterpriseOne JAS Classic Page host using an explicit `EnterpriseOneHost`
 * reference and optional timeout / `pageWindow` overrides.
 *
 * @public
 */
export function connectHost(host: EnterpriseOneHost, options?: ConnectHostOptions): EnterpriseOne
/**
 * Discovers the EnterpriseOne JAS host from `options.hostWindow` (or the default browser `window`
 * when omitted) and returns a connected `EnterpriseOne` handle.
 *
 * Throws `JdeConfigurationError` (`dispatch: 'not-sent'`) when no JAS host is present.
 *
 * @public
 */
export function connectHost(options?: ConnectHostOptions): EnterpriseOne
export function connectHost(
  hostOrOptions?: EnterpriseOneHost | ConnectHostOptions,
  maybeOptions?: ConnectHostOptions,
): EnterpriseOne {
  const { host, options, pageWindow } = resolveConnectionInputs(hostOrOptions, maybeOptions)
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const serviceBridge = resolveServiceCaller(host, pageWindow)
  const invokeWithFiles = buildFilesInvoker(host, timeoutMs)

  const client: OrchestrationClient = {
    supportsDispatchBarrier: true,
    invoke(orchestration, payload, dispatchOptions) {
      const cloned = clonePayload(payload)
      // Run synchronous final dispatch authority check right before Classic Page host handoff.
      dispatchOptions?.beforeSend?.()
      // The proxy's one known channel is this callback; E1AJAX has error paths that never fire it,
      // so silent failures settle through `withTimeout` as `OrchestrationTimeoutError`.
      const call = new Promise<unknown>((resolve, reject) => {
        try {
          host.AISProxy.callOrchestration(orchestration, cloned, (response) => {
            try {
              resolve(decodeHostResponse(host, orchestration, response))
            } catch (error: unknown) {
              // Often a sign-in page after the session ended; the request may still have run.
              reject(error)
            }
          })
        } catch (error: unknown) {
          // The proxy's internals aren't guaranteed, so a throw can't prove nothing was sent.
          console.error('EnterpriseOne: the host call failed.', describeError(error))
          reject(outcomeUnknown(`EnterpriseOne couldn’t send ${orchestration}.`, error))
        }
      })
      return withTimeout(call, orchestration, timeoutMs)
    },
    ...(serviceBridge === undefined
      ? {}
      : {
          callAISService(service, payload, serviceOptions) {
            return invokeService(
              host,
              serviceBridge.call,
              service,
              payload,
              timeoutMs,
              serviceOptions,
            )
          },
          async discover() {
            const response = await invokeService(
              host,
              serviceBridge.call,
              serviceBridge.discoverService,
              {},
              timeoutMs,
            )
            return parseDiscoverResponse(response)
          },
          async capabilities() {
            const response = await invokeService(
              host,
              serviceBridge.call,
              CAPABILITIES_SERVICE,
              {},
              timeoutMs,
            )
            return parseCapabilitiesResponse(response)
          },
        }),
    ...(invokeWithFiles === undefined ? {} : { invokeWithFiles }),
  }

  return {
    user: readEnterpriseUser(host),
    client,
    ...buildShellCapabilities(host, pageWindow),
  }
}
