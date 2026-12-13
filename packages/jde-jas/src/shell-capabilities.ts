import {
  describeError,
  validateE1AppLaunch,
  validateE1UbeLaunch,
  validateFastPathCommand,
  type E1AppLaunchRequest,
  type E1EmailRequest,
  type E1MeetingInviteRequest,
  type E1UbeLaunchRequest,
  type EnterpriseOne,
} from '@tamesystems/jde-ais'
import { JdeConfigurationError } from '@tamesystems/jde-wire'

import type {
  E1AppRunner,
  E1PageLauncher,
  E1UbeRunner,
  EnterpriseOneHost,
  PageHelperAppRunner,
  PageHelperWindow,
} from './types.ts'
import { readOptionalText } from './user-profile.ts'
import { subscribeCafeOneInterconnect } from './window.ts'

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
      throw new JdeConfigurationError(problem)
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
      throw new JdeConfigurationError(problem)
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
      throw new JdeConfigurationError(problem)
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
      console.error('EnterpriseOne sendEmailRequest failed:', describeError(caught))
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
      console.error('EnterpriseOne sendMeetingInviteRequest failed:', describeError(caught))
      return false
    }
  }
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
  return (listener) => subscribeCafeOneInterconnect(listener, pageWindow)
}

function attachMessagingCapabilities(host: EnterpriseOneHost, caps: Record<string, unknown>): void {
  const sendE1Email = resolveEmailSender(host)
  if (sendE1Email !== undefined) {
    caps['sendE1Email'] = sendE1Email
  }
  const sendE1MeetingInvite = resolveMeetingInviteSender(host)
  if (sendE1MeetingInvite !== undefined) {
    caps['sendE1MeetingInvite'] = sendE1MeetingInvite
  }
}

export function buildShellCapabilities(
  host: EnterpriseOneHost,
  pageWindow: PageHelperWindow | undefined,
): Partial<EnterpriseOne> {
  const caps: Record<string, unknown> = {}
  const openApp = resolveAppRunner(host, pageWindow)
  if (openApp !== undefined) {
    caps['openApp'] = openApp
  }
  const runUbe = resolveUbeRunner(host, pageWindow)
  if (runUbe !== undefined) {
    caps['runUbe'] = runUbe
  }
  const openPage = resolvePageLauncher(host, pageWindow)
  if (openPage !== undefined) {
    caps['openPage'] = openPage
  }
  const openFastPath = resolveFastPathRunner(host)
  if (openFastPath !== undefined) {
    caps['openFastPath'] = openFastPath
  }
  const openMessageCenter = resolveSimpleShellCall(
    host,
    host.openMessageCenter,
    'openMessageCenter',
  )
  if (openMessageCenter !== undefined) {
    caps['openMessageCenter'] = () => openMessageCenter()
  }
  attachMessagingCapabilities(host, caps)
  const syncRecentReports = resolveSimpleShellCall(
    host,
    host.syncRecentReports,
    'syncRecentReports',
  )
  if (syncRecentReports !== undefined) {
    caps['syncRecentReports'] = (force = false) => syncRecentReports(force)
  }
  const setCloseGuard = resolveCloseGuard(host)
  if (setCloseGuard !== undefined) {
    caps['setCloseGuard'] = setCloseGuard
  }
  const readCafeOneInterconnect = resolveCafeOneReader(host, pageWindow)
  if (readCafeOneInterconnect !== undefined) {
    caps['readCafeOneInterconnect'] = readCafeOneInterconnect
  }
  const subscribeCafeOne = resolveCafeOneSubscriber(pageWindow)
  if (subscribeCafeOne !== undefined) {
    caps['subscribeCafeOneInterconnect'] = subscribeCafeOne
  }
  return caps as Partial<EnterpriseOne>
}
