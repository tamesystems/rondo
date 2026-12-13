import type { AISBinaryUploadPart, BinaryFileLike } from '@tamesystems/jde-ais'

/**
 * Callback invoked by JAS `top.AISProxy` and `e1pagehelper.js` helpers with the raw AIS reply.
 *
 * @public
 */
export type AISServiceCallback = (response: unknown) => void

/**
 * Legacy 3-argument `callAISService` / `callAISServiceV2` / `callAISServiceV3` helper signature.
 *
 * @public
 */
export type AISServiceCaller = (
  input: unknown,
  service: string,
  callback: AISServiceCallback,
) => void

/**
 * Native `top.AISProxy.callService` signature observed on JAS Tools 9.2.26.2.
 *
 * @public
 */
export type AISProxyServiceCaller = (
  input: unknown,
  service: string,
  callback: AISServiceCallback,
  version?: string,
  method?: string,
  path?: readonly string[] | null,
) => void

/**
 * Native `top.AISProxy.callOrchestrationHandleFiles` signature observed on JAS Tools 9.2.26.2.
 *
 * @public
 */
export type AISOrchestrationFilesCaller = (
  input: unknown,
  filesIn: readonly (BinaryFileLike | AISBinaryUploadPart)[] | null,
  isDownload: boolean,
  orchestration: string,
  callback: AISServiceCallback,
) => void

/**
 * 7-argument `e1pagehelper.js` `window.runE1App` signature.
 *
 * @public
 */
export type PageHelperAppRunner = (
  appId: string,
  formId: string,
  version: string,
  menuSysCode: string,
  taskName: string,
  formDSTmpl: string,
  formDSData: string,
) => void

/**
 * 8-argument JAS shell `top.runE1App` signature (`mode` last, defaulting to `1`).
 *
 * @public
 */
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

/**
 * EnterpriseOne batch report (UBE) launcher function exposed on `top` or `e1pagehelper.js`.
 *
 * @public
 */
export type E1UbeRunner = (
  appId: string,
  launchAction: string,
  version: string,
  promptPO: string,
) => void

/**
 * EnterpriseOne Classic Page launcher function exposed on `top` or `e1pagehelper.js`.
 *
 * @public
 */
export type E1PageLauncher = (pageKey: string, pageNav: string) => void

/**
 * Minimal `message` event shape inspected by `subscribeCafeOneInterconnect` (structurally
 * satisfied by browser `MessageEvent`).
 *
 * @public
 */
export interface CafeOneInterconnectEvent {
  readonly data: unknown
  readonly origin?: string | undefined
}

/**
 * Subset of the EnterpriseOne JAS top window (`top.AISProxy`, identity getters, and shell
 * launchers) used by an embedded Classic Page.
 *
 * @public
 */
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

/**
 * Optional `e1pagehelper.js` globals and `postMessage` listener surface on the Classic Page's own
 * `window`. Standard browser `Window` instances satisfy this interface structurally.
 *
 * @public
 */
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
  location?: { readonly origin?: string | undefined } | undefined
  addEventListener?:
    | ((type: 'message', listener: (event: CafeOneInterconnectEvent) => void) => void)
    | undefined
  removeEventListener?:
    | ((type: 'message', listener: (event: CafeOneInterconnectEvent) => void) => void)
    | undefined
}

/**
 * Injected window handle accepted by `findHost` and `connectHost` without touching `globalThis.window`.
 *
 * Accepts either an embedded page window whose `top` property references the JAS shell window
 * (for example a browser `Window` or `{ top: fakeHost }`), or an `EnterpriseOneHost` directly.
 *
 * @public
 */
export interface HostWindowLike extends Partial<EnterpriseOneHost>, PageHelperWindow {
  readonly top?: unknown
}

/**
 * Configuration options for `connectHost`.
 *
 * @public
 */
export interface ConnectHostOptions {
  /** Timeout in milliseconds before an unsettled JAS proxy callback rejects with `OrchestrationTimeoutError` (defaults to `120_000`). */
  readonly timeoutMs?: number | undefined
  /** Optional Classic Page `window` exposing `e1pagehelper.js` helpers and `postMessage` listeners. */
  readonly pageWindow?: PageHelperWindow | undefined
  /** Optional injected window (or `EnterpriseOneHost`) to discover the JAS host from without reading global `window`. */
  readonly hostWindow?: HostWindowLike | undefined
}
