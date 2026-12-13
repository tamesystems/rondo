import {
  CAPABILITIES_SERVICE,
  DATA_SERVICE,
  DISCOVER_SERVICE,
  SERVICE_VERSION_2,
  SERVICE_VERSION_3,
  parseCapabilitiesResponse,
  parseDiscoverResponse,
} from './discover.ts'
import { describeError } from './errors.ts'
import {
  DEFAULT_TIMEOUT_MS,
  outcomeUnknown,
  parseResponse,
  validateE1AppLaunch,
  validateE1UbeLaunch,
  validateFastPathCommand,
  withTimeout,
  type AISServiceOptions,
  type ActiveE1PageInfo,
  type E1AppLaunchRequest,
  type E1EmailRequest,
  type E1MeetingInviteRequest,
  type E1UbeLaunchRequest,
  type EnterpriseOne,
  type EnterpriseUser,
  type OrchestrationClient,
  type OrchestrationFileOptions,
  type OrchestrationPayload,
  type UdoAuthority,
} from './orchestration.ts'

// EnterpriseOne exposes its session and AIS proxy on the top window of the JAS page that embeds
// a Classic Page. Oracle's e1pagehelper.js wraps these calls; we call `top.AISProxy` and shell
// helpers directly so pages stay standalone without loading `e1pagehelper.js`, requiring same-origin
// hosting with the JAS server. Verified against Tools 9.2.26.2 (see docs/JDE_HOST_SURFACE.md).
// https://docs.oracle.com/en/applications/jd-edwards/cross-product/9.2/eotjt/ais-call-apis.html

export type AISServiceCallback = (response: unknown) => void

export type AISServiceCaller = (
  input: unknown,
  service: string,
  callback: AISServiceCallback,
) => void

/** Native `top.AISProxy.callService` signature observed on JAS Tools 9.2.26.2. */
export type AISProxyServiceCaller = (
  input: unknown,
  service: string,
  callback: AISServiceCallback,
  version?: string,
  method?: string,
  path?: readonly string[] | null,
) => void

/** Native `top.AISProxy.callOrchestrationHandleFiles` signature observed on JAS Tools 9.2.26.2. */
export type AISOrchestrationFilesCaller = (
  input: unknown,
  filesIn: readonly File[] | null,
  isDownload: boolean,
  orchestration: string,
  callback: AISServiceCallback,
) => void

/** 7-argument `e1pagehelper.js` `window.runE1App` signature. */
export type PageHelperAppRunner = (
  appId: string,
  formId: string,
  version: string,
  menuSysCode: string,
  taskName: string,
  formDSTmpl: string,
  formDSData: string,
) => void

/** 8-argument JAS shell `top.runE1App` signature (`mode` last, defaulting to `1`). */
export type E1AppRunner = (
  appId: string,
  formId: string,
  version: string,
  menuSysCode: string,
  taskName: string,
  formDSTmpl: string,
  formDSData: string,
  mode?: number,
) => void

export type E1UbeRunner = (
  appId: string,
  launchAction: string,
  version: string,
  promptPO: string,
) => void

export type E1PageLauncher = (pageKey: string, pageNav: string) => void

/** The parts of the EnterpriseOne top window a Classic Page uses. */
export interface EnterpriseOneHost {
  AISProxy: {
    callOrchestration(
      orchestration: string,
      input: unknown,
      callback: AISServiceCallback,
      version?: string,
    ): void
    callService?: AISProxyServiceCaller | undefined
    callOrchestrationHandleFiles?: AISOrchestrationFilesCaller | undefined
    /** Legacy mock compatibility only; real JAS defines `AISProxy.callService` and `top.callAISService`. */
    callAISService?: AISServiceCaller | undefined
  }
  getUserId(): unknown
  /** Optional, and other pages share this window, so these are checked before use. */
  getUserInfo?: unknown
  getUserName?: unknown
  getEnvironment?: unknown
  getLoginRole?: unknown
  getRole?: unknown
  callAISService?: unknown
  callAISServiceV2?: unknown
  callAISServiceV3?: unknown
  runE1App?: unknown
  runE1AppWithUDO?: unknown
  runE1AppWithQuery?: unknown
  runE1AppFromWatchlist?: unknown
  runE1UBE?: unknown
  launchE1Page?: unknown
  doFastPath?: unknown
  openMessageCenter?: unknown
  sendEmailRequest?: unknown
  sendMeetingInviteRequest?: unknown
  syncRecentReports?: unknown
  setCloseMainWin?: unknown
  CheckForOracleSSOLoginPage?: unknown
  formInterconnectAvailable?: unknown
  getFormInterconnectById?: unknown
  getFormInterconnectByDesc?: unknown
  CHP_SP?: unknown
  jdeMenuParent?: unknown
  e1pagesInfo?: unknown
  notificationsModel?: unknown
}

/** Optional `e1pagehelper.js` globals on the page window. */
export interface PageHelperWindow {
  callAISService?: unknown
  callAISServiceV2?: unknown
  callAISServiceV3?: unknown
  DISCOVER_SERVICE?: unknown
  runE1App?: unknown
  runE1UBE?: unknown
  launchE1Page?: unknown
  formInterconnectAvailable?: unknown
  getFormInterconnectById?: unknown
  getFormInterconnectByDesc?: unknown
  location?: { readonly origin?: string } | undefined
  addEventListener?: ((type: string, listener: (event: MessageEvent) => void) => void) | undefined
  removeEventListener?:
    | ((type: string, listener: (event: MessageEvent) => void) => void)
    | undefined
}

const LEGACY_DATA_SERVICE = '/v2/dataservice'

function isHost(
  candidate: (Window & Partial<EnterpriseOneHost>) | null,
): candidate is Window & EnterpriseOneHost {
  if (typeof candidate?.AISProxy?.callOrchestration !== 'function') {
    return false
  }
  return typeof candidate.getUserId === 'function'
}

/** Returns the EnterpriseOne host window, or undefined when not embedded (or `top` is cross-origin). */
export function findHost(win: Window = window): EnterpriseOneHost | undefined {
  try {
    const { top } = win
    return isHost(top) ? top : undefined
  } catch {
    // Reading a cross-origin `top` throws a SecurityError.
    return undefined
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Shallow-clones plain object payloads because `top.AISProxy.callService` mutates `input` in place. */
function clonePayload<T>(payload: T): T {
  return isPlainRecord(payload) ? ({ ...payload } as T) : payload
}

function readOptionalText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value.trim() !== '' ? value : undefined
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return undefined
}

/** Name and environment are optional, so a problem with one never blocks the connection. */
function readOptional(host: EnterpriseOneHost, read: unknown): string | undefined {
  if (typeof read !== 'function') {
    return undefined
  }
  try {
    const value: unknown = read.call(host)
    return typeof value === 'string' && value !== '' ? value : undefined
  } catch (error: unknown) {
    console.error('EnterpriseOne: an optional host value could not be read.', describeError(error))
    return undefined
  }
}

function readUserInfoRecord(host: EnterpriseOneHost): Record<string, unknown> | undefined {
  if (typeof host.getUserInfo !== 'function') {
    return undefined
  }
  try {
    const info: unknown = host.getUserInfo.call(host)
    return isPlainRecord(info) ? info : undefined
  } catch (error: unknown) {
    console.error('EnterpriseOne: getUserInfo could not be read.', describeError(error))
    return undefined
  }
}

function readUserId(host: EnterpriseOneHost, fromInfo: string | undefined): string {
  if (fromInfo !== undefined && fromInfo.trim() !== '') {
    return fromInfo
  }
  const userId: unknown = host.getUserId()
  if (typeof userId === 'string' && userId.trim() !== '') {
    return userId
  }
  throw new Error(
    'EnterpriseOne didn’t provide a user ID. Check that “display system information” is enabled.',
  )
}

const USER_PROFILE_FIELDS: readonly (readonly [keyof EnterpriseUser, readonly string[]])[] = [
  ['addressNumber', ['addressNumber']],
  ['servicePack', ['servicePack']],
  ['locale', ['locale']],
  ['country', ['country']],
  ['language', ['lang', 'e1Lang']],
  ['dateFormat', ['simpleDateFormat', 'dateFormat']],
  ['dateSeparator', ['dateSeperator', 'dateSeparator']],
  ['decimalFormat', ['decimalFormat']],
  ['timeZone', ['userTimeZone']],
]

function firstInfoText(
  info: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (info === undefined) {
    return undefined
  }
  for (const key of keys) {
    const val = readOptionalText(info[key])
    if (val !== undefined) {
      return val
    }
  }
  return undefined
}

function readProfileExtras(info: Record<string, unknown> | undefined): Partial<EnterpriseUser> {
  const extras: Record<string, string> = {}
  for (const [target, keys] of USER_PROFILE_FIELDS) {
    const val = firstInfoText(info, keys)
    if (val !== undefined) {
      extras[target] = val
    }
  }
  return extras as Partial<EnterpriseUser>
}

function readShellUdoAuthority(host: EnterpriseOneHost): UdoAuthority | undefined {
  if (!isPlainRecord(host.CHP_SP)) {
    return undefined
  }
  const canCreate = host.CHP_SP.userHasCreateAuthority === true
  const canPublish = host.CHP_SP.userHasPublishAuthority === true
  const canReserve = host.CHP_SP.userHasReserveAuthority === true
  if (
    host.CHP_SP.userHasCreateAuthority === undefined &&
    host.CHP_SP.userHasPublishAuthority === undefined &&
    host.CHP_SP.userHasReserveAuthority === undefined
  ) {
    return undefined
  }
  return { canCreate, canPublish, canReserve }
}

function readActiveE1Page(host: EnterpriseOneHost): ActiveE1PageInfo | undefined {
  if (!isPlainRecord(host.CHP_SP) || !isPlainRecord(host.CHP_SP.activeE1page)) {
    return undefined
  }
  const active = host.CHP_SP.activeE1page
  const omwObjectName = readOptionalText(active.omwObjectName)
  const prodCode = readOptionalText(active.prodCode)
  const name = readOptionalText(active.name)
  if (omwObjectName === undefined && prodCode === undefined && name === undefined) {
    return undefined
  }
  return {
    ...(omwObjectName === undefined ? {} : { omwObjectName }),
    ...(prodCode === undefined ? {} : { prodCode }),
    ...(name === undefined ? {} : { name }),
  }
}

function readShellUiPreferences(host: EnterpriseOneHost): Partial<EnterpriseUser> {
  const prefs: Record<string, unknown> = {}
  const rtl =
    (isPlainRecord(host.jdeMenuParent) && host.jdeMenuParent.isRtlEnabled === true) ||
    (isPlainRecord(host.e1pagesInfo) &&
      (host.e1pagesInfo.isRTL === true || host.e1pagesInfo.isRTL === 'true'))
  if (rtl) {
    prefs.isRtl = true
  }
  const a11y =
    (isPlainRecord(host.jdeMenuParent) && host.jdeMenuParent.isAccessibilityEnabled === true) ||
    (isPlainRecord(host.notificationsModel) &&
      host.notificationsModel.userAccessibilityMode === true)
  if (a11y) {
    prefs.accessibilityMode = true
  }
  const authority = readShellUdoAuthority(host)
  if (authority !== undefined) {
    prefs.udoAuthority = authority
  }
  const activePage = readActiveE1Page(host)
  if (activePage !== undefined) {
    prefs.activePage = activePage
  }
  return prefs as Partial<EnterpriseUser>
}

/** Reads the signed-in profile in a single `getUserInfo()` call when available, falling back per getter. */
function readEnterpriseUser(host: EnterpriseOneHost): EnterpriseUser {
  const info = readUserInfoRecord(host)
  const userId = readUserId(host, firstInfoText(info, ['userId']))
  const userName = firstInfoText(info, ['fullName']) ?? readOptional(host, host.getUserName)
  const environment = firstInfoText(info, ['env']) ?? readOptional(host, host.getEnvironment)
  const role =
    firstInfoText(info, ['role']) ??
    readOptional(host, host.getLoginRole) ??
    readOptional(host, host.getRole)
  return {
    userId,
    userName,
    environment,
    ...(role === undefined ? {} : { role }),
    ...readProfileExtras(info),
    ...readShellUiPreferences(host),
  }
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
): { call: VersionedServiceBridge; discoverService: string } | undefined {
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

function decodeHostResponse(host: EnterpriseOneHost, label: string, response: unknown): unknown {
  if (isSsoSignInResponse(host, response)) {
    throw outcomeUnknown(
      `Your EnterpriseOne session appears to have expired while calling ${label}. Sign in again and verify EnterpriseOne.`,
    )
  }
  try {
    return parseResponse(response)
  } catch (error: unknown) {
    throw outcomeUnknown(`Unreadable response from ${label}.`, error)
  }
}

function invokeService(
  host: EnterpriseOneHost,
  caller: VersionedServiceBridge,
  service: string,
  payload: unknown,
  timeoutMs: number,
  options?: AISServiceOptions,
): Promise<unknown> {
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

export interface ConnectHostOptions {
  readonly timeoutMs?: number | undefined
  readonly pageWindow?: PageHelperWindow | undefined
}

function encodeInterconnect(params: Readonly<Record<string, string>> | undefined): {
  readonly formDSTmpl: string
  readonly formDSData: string
} {
  const entries = Object.entries(params ?? {}).filter(([key]) => key.trim() !== '')
  if (entries.length === 0) {
    return { formDSTmpl: '', formDSData: '' }
  }
  const clean = (text: string) => text.replaceAll('|', '').trim()
  return {
    formDSTmpl: `|${entries.map(([key]) => clean(key)).join('|')}|`,
    formDSData: `|${entries.map(([, val]) => clean(val)).join('|')}|`,
  }
}

function serializeAdhocQuery(raw: string | Readonly<Record<string, unknown>> | undefined): string {
  if (typeof raw === 'string') {
    return raw.trim()
  }
  if (raw !== undefined) {
    return JSON.stringify(raw)
  }
  return ''
}

function callHostFn(host: EnterpriseOneHost, fn: unknown, args: readonly unknown[]): boolean {
  if (typeof fn !== 'function') {
    return false
  }
  ;(fn as (...params: unknown[]) => void).apply(host, [...args])
  return true
}

function trimmedText(value: string | undefined): string {
  return value === undefined ? '' : value.trim()
}

function trySpecialAppLaunch(
  host: EnterpriseOneHost,
  appId: string,
  formId: string,
  version: string,
  formDSTmpl: string,
  formDSData: string,
  request: E1AppLaunchRequest,
): boolean | undefined {
  const watchlistId = trimmedText(request.watchlistId)
  if (
    watchlistId !== '' &&
    callHostFn(host, host.runE1AppFromWatchlist, [appId, formId, version, watchlistId])
  ) {
    return true
  }
  const queryId = trimmedText(request.queryId)
  const personalFormId = trimmedText(request.personalFormId)
  if (
    personalFormId !== '' &&
    callHostFn(host, host.runE1AppWithUDO, [appId, formId, version, '', queryId, personalFormId])
  ) {
    return true
  }
  const adhocJson = serializeAdhocQuery(request.adhocQueryJSON)
  if (
    (queryId !== '' || adhocJson !== '') &&
    callHostFn(host, host.runE1AppWithQuery, [
      appId,
      formId,
      version,
      queryId,
      formDSTmpl,
      formDSData,
      adhocJson,
    ])
  ) {
    return true
  }
  return undefined
}

function resolveAppRunner(
  host: EnterpriseOneHost,
  pageWindow: PageHelperWindow | undefined,
): ((request: E1AppLaunchRequest) => boolean) | undefined {
  const pageRunner =
    typeof pageWindow?.runE1App === 'function'
      ? (pageWindow.runE1App as PageHelperAppRunner)
      : undefined
  const hostRunner =
    typeof host.runE1App === 'function' ? (host.runE1App as E1AppRunner) : undefined
  if (pageRunner === undefined && hostRunner === undefined) {
    return undefined
  }
  return (request: E1AppLaunchRequest): boolean => {
    const problem = validateE1AppLaunch(request)
    if (problem !== undefined) {
      throw new Error(problem)
    }
    const appId = request.appId.trim().toUpperCase()
    const formId = request.formId.trim().toUpperCase()
    const version = request.version?.trim().toUpperCase() ?? ''
    const { formDSTmpl, formDSData } = encodeInterconnect(request.params)
    try {
      const special = trySpecialAppLaunch(
        host,
        appId,
        formId,
        version,
        formDSTmpl,
        formDSData,
        request,
      )
      if (special !== undefined) {
        return special
      }
      if (pageRunner !== undefined) {
        pageRunner.call(pageWindow, appId, formId, version, '', '', formDSTmpl, formDSData)
        return true
      }
      if (hostRunner !== undefined) {
        hostRunner.call(
          host,
          appId,
          formId,
          version,
          '',
          '',
          formDSTmpl,
          formDSData,
          request.mode ?? 1,
        )
        return true
      }
      return false
    } catch (error: unknown) {
      console.error('EnterpriseOne: runE1App failed.', describeError(error))
      return false
    }
  }
}

function resolveUbeRunner(
  host: EnterpriseOneHost,
  pageWindow: PageHelperWindow | undefined,
): ((request: E1UbeLaunchRequest) => boolean) | undefined {
  let fn: E1UbeRunner | undefined
  let receiver: unknown
  if (typeof pageWindow?.runE1UBE === 'function') {
    fn = pageWindow.runE1UBE as E1UbeRunner
    receiver = pageWindow
  } else if (typeof host.runE1UBE === 'function') {
    fn = host.runE1UBE as E1UbeRunner
    receiver = host
  }
  if (fn === undefined) {
    return undefined
  }
  const boundFn = fn
  return (request: E1UbeLaunchRequest): boolean => {
    const problem = validateE1UbeLaunch(request)
    if (problem !== undefined) {
      throw new Error(problem)
    }
    try {
      boundFn.call(
        receiver,
        request.ubeId.trim().toUpperCase(),
        request.launchAction?.trim() ?? '',
        request.version?.trim().toUpperCase() ?? '',
        request.promptPO?.trim() ?? '',
      )
      return true
    } catch (error: unknown) {
      console.error('EnterpriseOne: runE1UBE failed.', describeError(error))
      return false
    }
  }
}

function resolvePageLauncher(
  host: EnterpriseOneHost,
  pageWindow: PageHelperWindow | undefined,
): ((pageKey: string, pageNav?: string) => boolean) | undefined {
  let fn: E1PageLauncher | undefined
  let receiver: unknown
  if (typeof pageWindow?.launchE1Page === 'function') {
    fn = pageWindow.launchE1Page as E1PageLauncher
    receiver = pageWindow
  } else if (typeof host.launchE1Page === 'function') {
    fn = host.launchE1Page as E1PageLauncher
    receiver = host
  }
  if (fn === undefined) {
    return undefined
  }
  const boundFn = fn
  return (pageKey: string, pageNav = ''): boolean => {
    const cleanKey = pageKey.trim()
    if (cleanKey === '') {
      return false
    }
    try {
      boundFn.call(receiver, cleanKey, pageNav)
      return true
    } catch (error: unknown) {
      console.error('EnterpriseOne: launchE1Page failed.', describeError(error))
      return false
    }
  }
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
    files: readonly File[] | null,
    options?: OrchestrationFileOptions,
  ) => {
    const call = new Promise<unknown>((resolve, reject) => {
      try {
        fn.call(
          host.AISProxy,
          clonePayload(payload),
          files,
          options?.isDownload ?? false,
          orchestration,
          (response) => {
            try {
              resolve(parseResponse(response))
            } catch (error: unknown) {
              reject(outcomeUnknown(`Unreadable response from ${orchestration}.`, error))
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

function resolveFastPathRunner(
  host: EnterpriseOneHost,
): ((command: string) => boolean) | undefined {
  if (typeof host.doFastPath !== 'function') {
    return undefined
  }
  const fn = host.doFastPath as (cmd: string) => void
  return (command: string): boolean => {
    const problem = validateFastPathCommand(command)
    if (problem !== undefined) {
      throw new Error(problem)
    }
    try {
      fn.call(host, command.trim())
      return true
    } catch (error: unknown) {
      console.error('EnterpriseOne: doFastPath failed.', describeError(error))
      return false
    }
  }
}

function resolveSimpleShellCall(
  host: EnterpriseOneHost,
  fn: unknown,
  label: string,
): ((...args: unknown[]) => boolean) | undefined {
  if (typeof fn !== 'function') {
    return undefined
  }
  const bound = fn as (...args: unknown[]) => void
  return (...args: unknown[]): boolean => {
    try {
      bound.call(host, ...args)
      return true
    } catch (error: unknown) {
      console.error(`EnterpriseOne: ${label} failed.`, describeError(error))
      return false
    }
  }
}

function resolveCloseGuard(host: EnterpriseOneHost): ((allowClose: boolean) => void) | undefined {
  if (typeof host.setCloseMainWin !== 'function') {
    return undefined
  }
  const fn = host.setCloseMainWin as (allow: boolean) => void
  return (allowClose: boolean): void => {
    try {
      fn.call(host, allowClose)
    } catch (error: unknown) {
      console.error('EnterpriseOne: setCloseMainWin failed.', describeError(error))
    }
  }
}

function pickCafeOneSource(
  host: EnterpriseOneHost,
  pageWindow: PageHelperWindow | undefined,
):
  | {
      formInterconnectAvailable?: unknown
      getFormInterconnectById?: unknown
      getFormInterconnectByDesc?: unknown
    }
  | undefined {
  if (
    typeof pageWindow?.getFormInterconnectById === 'function' ||
    typeof pageWindow?.getFormInterconnectByDesc === 'function'
  ) {
    return pageWindow
  }
  if (
    typeof host.getFormInterconnectById === 'function' ||
    typeof host.getFormInterconnectByDesc === 'function'
  ) {
    return host
  }
  return undefined
}

function resolveCafeOneReader(
  host: EnterpriseOneHost,
  pageWindow: PageHelperWindow | undefined,
): ((keyOrId: string, byDescription?: boolean) => string | undefined) | undefined {
  const source = pickCafeOneSource(host, pageWindow)
  if (source === undefined) {
    return undefined
  }
  return (keyOrId: string, byDescription = false): string | undefined => {
    const clean = keyOrId.trim()
    if (clean === '') {
      return undefined
    }
    try {
      if (
        typeof source.formInterconnectAvailable === 'function' &&
        !(source.formInterconnectAvailable as () => unknown).call(source)
      ) {
        return undefined
      }
      const reader = byDescription
        ? source.getFormInterconnectByDesc
        : source.getFormInterconnectById
      if (typeof reader !== 'function') {
        return undefined
      }
      return readOptionalText((reader as (key: string) => unknown).call(source, clean))
    } catch {
      return undefined
    }
  }
}

function resolveEmailSender(
  host: EnterpriseOneHost,
): ((request: E1EmailRequest) => boolean) | undefined {
  if (typeof host.sendEmailRequest !== 'function') {
    return undefined
  }
  const fn = host.sendEmailRequest as (payload: Record<string, unknown>) => unknown
  return (request: E1EmailRequest): boolean => {
    const formTitle = request.formTitle.trim()
    const parameterizedURL = request.parameterizedURL.trim()
    if (formTitle === '' && parameterizedURL === '') {
      return false
    }
    const recipients = request.recipients?.trim() ?? ''
    const payload: Record<string, unknown> = {
      formTitle,
      parameterizedURL,
      ...(recipients !== '' ? { emailReceipients: recipients } : {}),
      showParameterizedURL: request.showParameterizedURL ?? true,
      ...(request.mailtoInNewWindow !== undefined
        ? { mailtoInNewWindow: request.mailtoInNewWindow }
        : {}),
    }
    try {
      fn.call(host, payload)
      return true
    } catch (caught: unknown) {
      console.error('EnterpriseOne sendEmailRequest failed:', caught)
      return false
    }
  }
}

function resolveMeetingInviteSender(
  host: EnterpriseOneHost,
): ((request: E1MeetingInviteRequest) => boolean) | undefined {
  if (typeof host.sendMeetingInviteRequest !== 'function') {
    return undefined
  }
  const fn = host.sendMeetingInviteRequest as (payload: Record<string, unknown>) => unknown
  return (request: E1MeetingInviteRequest): boolean => {
    const formTitle = request.formTitle.trim()
    const parameterizedURL = request.parameterizedURL.trim()
    if (formTitle === '' && parameterizedURL === '') {
      return false
    }
    const payload: Record<string, unknown> = {
      formTitle,
      parameterizedURL,
      meetingInviteReceipients: request.recipients?.trim() ?? '',
      showParameterizedURL: request.showParameterizedURL ?? true,
      useThunderbird: request.useThunderbird ?? false,
    }
    try {
      fn.call(host, payload)
      return true
    } catch (caught: unknown) {
      console.error('EnterpriseOne sendMeetingInviteRequest failed:', caught)
      return false
    }
  }
}

function normalizeCafeOneMap(source: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, val] of Object.entries(source)) {
    const cleanKey = key.trim()
    if (cleanKey === '') {
      continue
    }
    if (typeof val === 'string') {
      out[cleanKey] = val
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      out[cleanKey] = String(val)
    }
  }
  return out
}

/** Extracts CafeOne / Form Interconnect key-value maps from same-origin JAS `postMessage` payloads. */
export function parseCafeOneMessagePayload(
  data: unknown,
): Readonly<Record<string, string>> | undefined {
  if (!isPlainRecord(data)) {
    return undefined
  }
  const nested = data['cafeOneParams'] ?? data['formInterconnect']
  if (isPlainRecord(nested)) {
    const map = normalizeCafeOneMap(nested)
    return Object.keys(map).length > 0 ? map : undefined
  }
  if (
    (data['type'] === 'e1:cafeone' || data['type'] === 'cafeone:interconnect') &&
    isPlainRecord(data['params'])
  ) {
    const map = normalizeCafeOneMap(data['params'])
    return Object.keys(map).length > 0 ? map : undefined
  }
  return undefined
}

function resolveCafeOneSubscriber(
  pageWindow: PageHelperWindow | undefined,
): ((listener: (params: Readonly<Record<string, string>>) => void) => () => void) | undefined {
  if (
    typeof pageWindow?.addEventListener !== 'function' ||
    typeof pageWindow?.removeEventListener !== 'function'
  ) {
    return undefined
  }
  const add = pageWindow.addEventListener.bind(pageWindow)
  const remove = pageWindow.removeEventListener.bind(pageWindow)
  const expectedOrigin = pageWindow.location?.origin ?? ''
  return (listener) => {
    const handler = (event: MessageEvent): void => {
      if (expectedOrigin !== '' && event.origin !== '' && event.origin !== expectedOrigin) {
        return
      }
      const parsed = parseCafeOneMessagePayload(event.data)
      if (parsed !== undefined) {
        listener(parsed)
      }
    }
    add('message', handler)
    return () => remove('message', handler)
  }
}

function attachMessagingCapabilities(host: EnterpriseOneHost, caps: Record<string, unknown>): void {
  const sendE1Email = resolveEmailSender(host)
  if (sendE1Email !== undefined) {
    caps.sendE1Email = sendE1Email
  }
  const sendE1MeetingInvite = resolveMeetingInviteSender(host)
  if (sendE1MeetingInvite !== undefined) {
    caps.sendE1MeetingInvite = sendE1MeetingInvite
  }
}

function buildShellCapabilities(
  host: EnterpriseOneHost,
  pageWindow: PageHelperWindow | undefined,
): Partial<EnterpriseOne> {
  const caps: Record<string, unknown> = {}
  const openApp = resolveAppRunner(host, pageWindow)
  if (openApp !== undefined) {
    caps.openApp = openApp
  }
  const runUbe = resolveUbeRunner(host, pageWindow)
  if (runUbe !== undefined) {
    caps.runUbe = runUbe
  }
  const openPage = resolvePageLauncher(host, pageWindow)
  if (openPage !== undefined) {
    caps.openPage = openPage
  }
  const openFastPath = resolveFastPathRunner(host)
  if (openFastPath !== undefined) {
    caps.openFastPath = openFastPath
  }
  const openMessageCenter = resolveSimpleShellCall(
    host,
    host.openMessageCenter,
    'openMessageCenter',
  )
  if (openMessageCenter !== undefined) {
    caps.openMessageCenter = () => openMessageCenter()
  }
  attachMessagingCapabilities(host, caps)
  const syncRecentReports = resolveSimpleShellCall(
    host,
    host.syncRecentReports,
    'syncRecentReports',
  )
  if (syncRecentReports !== undefined) {
    caps.syncRecentReports = (force = false) => syncRecentReports(force)
  }
  const setCloseGuard = resolveCloseGuard(host)
  if (setCloseGuard !== undefined) {
    caps.setCloseGuard = setCloseGuard
  }
  const readCafeOneInterconnect = resolveCafeOneReader(host, pageWindow)
  if (readCafeOneInterconnect !== undefined) {
    caps.readCafeOneInterconnect = readCafeOneInterconnect
  }
  const subscribeCafeOneInterconnect = resolveCafeOneSubscriber(pageWindow)
  if (subscribeCafeOneInterconnect !== undefined) {
    caps.subscribeCafeOneInterconnect = subscribeCafeOneInterconnect
  }
  return caps as Partial<EnterpriseOne>
}

export function connectHost(
  host: EnterpriseOneHost,
  {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    pageWindow = typeof window === 'undefined' ? undefined : (window as PageHelperWindow),
  }: ConnectHostOptions = {},
): EnterpriseOne {
  const serviceBridge = resolveServiceCaller(host, pageWindow)
  const invokeWithFiles = buildFilesInvoker(host, timeoutMs)

  const client: OrchestrationClient = {
    invoke(orchestration, payload) {
      // The proxy's one known channel is this callback; E1AJAX has error paths that never fire it,
      // so silent failures settle through `withTimeout` as `OrchestrationTimeoutError`.
      const call = new Promise<unknown>((resolve, reject) => {
        try {
          host.AISProxy.callOrchestration(orchestration, clonePayload(payload), (response) => {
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
          callAISService(service, payload, options) {
            return invokeService(host, serviceBridge.call, service, payload, timeoutMs, options)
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
