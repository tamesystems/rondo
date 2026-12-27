import {
  AisSessionExpiredError,
  DEFAULT_TIMEOUT_MS,
  RESPONSE_CHARS_MAX,
  outcomeUnknown,
  parseResponse,
  withTimeout,
  type AISBinaryUploadPart,
  type AISServiceOptions,
  type BinaryFileLike,
  type EnterpriseOne,
  type OrchestrationClient,
  type OrchestrationDispatchOptions,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
} from '@tamesystems/jde-ais'
import {
  CAPABILITIES_SERVICE,
  DISCOVER_SERVICE,
  parseCapabilitiesResponse,
  parseDiscoverResponse,
  SERVICE_VERSION_2,
  SERVICE_VERSION_3,
} from '@tamesystems/jde-ais/discover'
import { classifyReply, JdeConfigurationError, RESPONSE_BYTES_MAX } from '@tamesystems/jde-wire'

import { buildShellCapabilities } from './shell-capabilities.ts'
import type {
  AISServiceCallback,
  AISServiceCaller,
  ConnectHostOptions,
  EnterpriseOneHost,
  HostWindowLike,
  PageHelperWindow,
} from './types.ts'
import { readEnterpriseUser } from './user-profile.ts'
import {
  findHost,
  isEnterpriseOneHost,
  isPlainRecord,
  optional,
  readDefaultBrowserWindow,
} from './window.ts'

// EnterpriseOne exposes its session and AIS proxy on the top window of the JAS page that embeds
// a Classic Page. Oracle's e1pagehelper.js wraps these calls; we call `top.AISProxy` and shell
// helpers directly so pages stay standalone without loading `e1pagehelper.js`, requiring same-origin
// hosting with the JAS server. Verified against Tools 9.2.26.2.

function isStrictPlainObject(value: object): value is Record<string, unknown> {
  if (Object.prototype.toString.call(value) !== '[object Object]') {
    return false
  }
  const proto: unknown = Object.getPrototypeOf(value)
  if (proto === null || proto === Object.prototype) {
    return true
  }
  // Cross-frame plain objects have a foreign Object.prototype whose constructor is named 'Object'
  // and whose own prototype is null.
  return (
    typeof proto === 'object' &&
    Object.getPrototypeOf(proto) === null &&
    (proto as { readonly constructor?: { readonly name?: unknown } }).constructor?.name === 'Object'
  )
}

function cloneBinaryObject(value: object, seen: WeakMap<object, unknown>): unknown {
  if (value instanceof ArrayBuffer) {
    const out = value.slice(0)
    seen.set(value, out)
    return out
  }
  if (ArrayBuffer.isView(value)) {
    const sliced = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
    const out =
      value instanceof DataView
        ? new DataView(sliced)
        : new (value.constructor as new (buf: ArrayBufferLike) => ArrayBufferView)(sliced)
    seen.set(value, out)
    return out
  }
  return undefined
}

function cloneUnknownObject(value: object, seen: WeakMap<object, unknown>): unknown {
  if (typeof URL !== 'undefined' && value instanceof URL) {
    const out = new URL(value.href)
    seen.set(value, out)
    return out
  }
  try {
    const cloned: unknown = structuredClone(value)
    seen.set(value, cloned)
    return cloned
  } catch {
    const out: Record<string, unknown> = {}
    seen.set(value, out)
    for (const [key, nested] of Object.entries(value)) {
      Object.defineProperty(out, key, {
        value: clonePayloadValue(nested, seen),
        writable: true,
        enumerable: true,
        configurable: true,
      })
    }
    return out
  }
}

function cloneBuiltInObject(value: object, seen: WeakMap<object, unknown>): unknown {
  const binary = cloneBinaryObject(value, seen)
  if (binary !== undefined) {
    return binary
  }
  if (value instanceof Date) {
    const out = new Date(value.getTime())
    seen.set(value, out)
    return out
  }
  if (value instanceof RegExp) {
    const out = new RegExp(value.source, value.flags)
    out.lastIndex = value.lastIndex
    seen.set(value, out)
    return out
  }
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>()
    seen.set(value, out)
    for (const [k, v] of value.entries()) {
      out.set(clonePayloadValue(k, seen), clonePayloadValue(v, seen))
    }
    return out
  }
  if (value instanceof Set) {
    const out = new Set<unknown>()
    seen.set(value, out)
    for (const item of value.values()) {
      out.add(clonePayloadValue(item, seen))
    }
    return out
  }
  return cloneUnknownObject(value, seen)
}

/** Deeply clones object/array/collection payloads because `top.AISProxy.callService` mutates `input` in place. */
function clonePayloadValue(value: unknown, seen: WeakMap<object, unknown>): unknown {
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (seen.has(value)) {
    return seen.get(value)
  }
  if (Array.isArray(value)) {
    const out: unknown[] = []
    seen.set(value, out)
    for (const item of value) {
      out.push(clonePayloadValue(item, seen))
    }
    return out
  }
  if (isStrictPlainObject(value)) {
    const out: Record<string, unknown> = {}
    seen.set(value, out)
    for (const [key, nested] of Object.entries(value)) {
      Object.defineProperty(out, key, {
        value: clonePayloadValue(nested, seen),
        writable: true,
        enumerable: true,
        configurable: true,
      })
    }
    return out
  }
  return cloneBuiltInObject(value, seen)
}

function clonePayload<T>(payload: T): T {
  return clonePayloadValue(payload, new WeakMap()) as T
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
  return {
    service,
    version: options?.version,
    method: options?.method,
    path: options?.path?.slice(),
  }
}

type PreparedCall = (callback: AISServiceCallback) => void

type VersionedServiceBridge = (
  input: unknown,
  service: string,
  options?: AISServiceOptions,
) => PreparedCall

function serviceHelpers(receiver: PageHelperWindow | undefined) {
  const bind = (fn: unknown) =>
    typeof fn === 'function' ? (fn as AISServiceCaller).bind(receiver) : undefined
  return new Map<string | undefined, AISServiceCaller | undefined>([
    [undefined, bind(optional(() => receiver?.callAISService))],
    [SERVICE_VERSION_2, bind(optional(() => receiver?.callAISServiceV2))],
    [SERVICE_VERSION_3, bind(optional(() => receiver?.callAISServiceV3))],
  ])
}

function resolveServiceCaller(
  host: EnterpriseOneHost,
  proxy: EnterpriseOneHost['AISProxy'],
  pageWindow: PageHelperWindow | undefined,
) {
  const serviceName = optional(() => pageWindow?.DISCOVER_SERVICE)
  const discoverService =
    typeof serviceName === 'string' && serviceName.trim() !== '' ? serviceName : DISCOVER_SERVICE
  const fn = optional(() => proxy.callService)
  const native = typeof fn === 'function' ? fn.bind(proxy) : undefined
  const page = serviceHelpers(pageWindow)
  const top = pageWindow === host ? page : serviceHelpers(host)
  if (!native && ![...page.values(), ...top.values()].some(Boolean)) {
    return undefined
  }
  return {
    discoverService,
    metadata: Boolean(native ?? page.get(undefined) ?? top.get(undefined)),
    call: (input: unknown, service: string, options: AISServiceOptions = {}): PreparedCall => {
      const { files, payloadField, responseType } = options
      if (files !== undefined || payloadField !== undefined || responseType === 'binary') {
        throw new JdeConfigurationError('Page services only support JSON requests and replies.')
      }
      const { version, method, path } = normalizeServiceCall(service, options)
      const safeInput = clonePayload(input)
      const helper = page.get(version) ?? (native ? undefined : top.get(version))
      if (helper && method === undefined && path === undefined) {
        return (cb) => helper(safeInput, service, cb)
      }
      if (native) {
        return (cb) => native(safeInput, service, cb, version, method, path)
      }
      throw new JdeConfigurationError('Unsupported service version, method or path.')
    },
  }
}

function isSsoSignInResponse(host: EnterpriseOneHost, response: unknown): boolean {
  if (
    typeof response !== 'string' ||
    response.length > RESPONSE_CHARS_MAX ||
    !response.trimStart().startsWith('<')
  ) {
    return false
  }
  const check = host.CheckForOracleSSOLoginPage
  return typeof check === 'function' && Boolean(check.call(host, response))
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
  let parsed: unknown
  let expired: boolean
  let login: boolean
  try {
    login = isSsoSignInResponse(host, response)
    parsed = login ? null : parseResponse(response)
    if (typeof (parsed as { then?: unknown } | null)?.then === 'function') {
      throw new Error('Unexpected promise-like reply')
    }
    const codes = isPlainRecord(parsed) ? [parsed['code'], parsed['errorCode']] : []
    expired =
      codes.includes('SESSION_EXPIRED') ||
      codes.includes('INVALID_TOKEN') ||
      classifyReply(parsed).status === 'expired'
    // A host-owned object could acquire a throwing or callable then between promise resolutions.
    if (typeof response !== 'string') {
      parsed = structuredClone(parsed)
    }
  } catch (error: unknown) {
    throw outcomeUnknown(`Unreadable response from ${label}.`, error)
  }
  if (login) {
    throw outcomeUnknown(
      `Your EnterpriseOne session appears to have expired while calling ${label}. Sign in again and verify EnterpriseOne.`,
    )
  }
  if (expired) {
    throw new AisSessionExpiredError(
      'Your EnterpriseOne session token is no longer valid. Sign in again.',
    )
  }
  return parsed
}

function createHandoff(
  host: EnterpriseOneHost,
  proxy: EnterpriseOneHost['AISProxy'],
  timeoutMs: number,
) {
  return (orchestration: string, send: PreparedCall, options?: OrchestrationDispatchOptions) => {
    const { orchestrationVersion, responseBytesMax, beforeSend } = options ?? {}
    if (
      orchestrationVersion !== undefined ||
      (responseBytesMax !== undefined && responseBytesMax !== RESPONSE_BYTES_MAX)
    ) {
      throw new JdeConfigurationError(
        'EnterpriseOne pages cannot enforce an orchestration version or custom response byte limit.',
      )
    }
    if (host.AISProxy !== proxy) {
      throw new JdeConfigurationError('The EnterpriseOne connection changed. Reconnect.')
    }
    let settled = false
    const call = new Promise<unknown>((resolve, reject) => {
      const callback = (response: unknown) => {
        if (settled) {
          return
        }
        settled = true
        try {
          resolve(decodeHostResponse(host, orchestration, response))
        } catch (error: unknown) {
          reject(error)
        }
      }
      beforeSend?.()
      try {
        send(callback)
      } catch (error: unknown) {
        settled = true
        reject(outcomeUnknown(`EnterpriseOne couldn’t send ${orchestration}.`, error))
      }
    })
    return withTimeout(call, orchestration, timeoutMs).finally(() => {
      settled = true
    })
  }
}

type Handoff = ReturnType<typeof createHandoff>

function invokeService(
  handoff: Handoff,
  caller: VersionedServiceBridge,
  service: string,
  payload: unknown,
  options?: AISServiceOptions,
): Promise<unknown> {
  return handoff(service, caller(payload, service, options), options)
}

function buildFilesInvoker(
  proxy: EnterpriseOneHost['AISProxy'],
  handoff: Handoff,
): NonNullable<OrchestrationClient['invokeWithFiles']> | undefined {
  const fn = optional(() => proxy.callOrchestrationHandleFiles)
  if (typeof fn !== 'function') {
    return undefined
  }
  return async (
    orchestration: string,
    payload: OrchestrationPayload,
    files: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
    options?: OrchestrationFileOptions,
  ) => {
    const cloned = clonePayload(payload)
    const send = fn.bind(proxy, cloned, files, options?.isDownload ?? false, orchestration)
    return handoff(orchestration, send, options)
  }
}

function metadata<T>(response: unknown, keys: [string, string], parse: (value: unknown) => T): T {
  try {
    if (Array.isArray(response)) {
      return parse({ [keys[0]]: response })
    }
    if (
      isPlainRecord(response) &&
      classifyReply(response).status === 'ok' &&
      keys.some((key) => Object.hasOwn(response, key) && Array.isArray(response[key]))
    ) {
      return parse(response)
    }
  } catch (error) {
    throw outcomeUnknown('Could not read EnterpriseOne service information.', error)
  }
  throw outcomeUnknown('EnterpriseOne did not return the requested service information.')
}

function resolveConnectionInputs(
  hostOrOptions: EnterpriseOneHost | ConnectHostOptions | undefined,
  maybeOptions: ConnectHostOptions | undefined,
): {
  readonly host: EnterpriseOneHost
  readonly options: ConnectHostOptions
  readonly pageWindow: PageHelperWindow | undefined
} {
  const explicit =
    maybeOptions !== undefined ||
    (hostOrOptions !== undefined && ('AISProxy' in hostOrOptions || 'getUserId' in hostOrOptions))
  const options: ConnectHostOptions =
    (explicit ? maybeOptions : (hostOrOptions as ConnectHostOptions)) ?? {}
  const source = options.hostWindow ?? (explicit ? undefined : readDefaultBrowserWindow())
  const host = explicit ? hostOrOptions : findHost(source)
  if (!isEnterpriseOneHost(host)) {
    throw new JdeConfigurationError(
      'EnterpriseOne host window was not found. Ensure this page is embedded in JD Edwards EnterpriseOne or pass hostWindow.',
    )
  }
  const pageWindow = 'pageWindow' in options ? options.pageWindow : source
  const conflicts = (page?: HostWindowLike) =>
    page && (page.top !== undefined || 'AISProxy' in page) && findHost(page) !== host
  if ([source, pageWindow].some(conflicts)) {
    throw new JdeConfigurationError('The EnterpriseOne page belongs to a different host.')
  }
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
  try {
    return connect(resolveConnectionInputs(hostOrOptions, maybeOptions))
  } catch (error) {
    if (error instanceof JdeConfigurationError) {
      throw error
    }
    throw new JdeConfigurationError('Could not read the EnterpriseOne host or signed-in user.', {
      cause: error,
    })
  }
}

function resolveJasTargetIdentity(
  pageWindow:
    | { readonly location?: { readonly origin?: string | undefined } | undefined }
    | undefined,
): string | undefined {
  try {
    const rawOrigin = pageWindow?.location?.origin?.trim() ?? ''
    return rawOrigin !== '' && rawOrigin !== 'null'
      ? `jas:${rawOrigin.replace(/\/+$/, '')}`
      : undefined
  } catch {
    return undefined
  }
}

function connect(inputs: ReturnType<typeof resolveConnectionInputs>): EnterpriseOne {
  const { host, options, pageWindow } = inputs
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const proxy = host.AISProxy
  const invoke = proxy.callOrchestration.bind(proxy)
  const handoff = createHandoff(host, proxy, timeoutMs)
  const serviceBridge = resolveServiceCaller(host, proxy, pageWindow)
  const invokeWithFiles = buildFilesInvoker(proxy, handoff)

  const client: OrchestrationClient = {
    supportsDispatchBarrier: true,
    async invoke(orchestration, payload, dispatchOptions) {
      const cloned = clonePayload(payload)
      return handoff(orchestration, (cb) => invoke(orchestration, cloned, cb), dispatchOptions)
    },
    ...(serviceBridge === undefined
      ? {}
      : {
          async callAISService(service, payload, serviceOptions) {
            return invokeService(handoff, serviceBridge.call, service, payload, serviceOptions)
          },
        }),
    ...(!serviceBridge?.metadata
      ? {}
      : {
          async discover() {
            const response = await invokeService(
              handoff,
              serviceBridge.call,
              serviceBridge.discoverService,
              {},
            )
            return metadata(response, ['orchestrations', 'services'], parseDiscoverResponse)
          },
          async capabilities() {
            const response = await invokeService(
              handoff,
              serviceBridge.call,
              CAPABILITIES_SERVICE,
              {},
            )
            return metadata(response, ['capabilityList', 'capabilities'], parseCapabilitiesResponse)
          },
        }),
    ...(invokeWithFiles === undefined ? {} : { invokeWithFiles }),
  }

  const targetIdentity = resolveJasTargetIdentity(pageWindow)

  return {
    user: readEnterpriseUser(host),
    client,
    ...(targetIdentity !== undefined ? { targetIdentity } : {}),
    ...buildShellCapabilities(host, pageWindow),
  }
}
