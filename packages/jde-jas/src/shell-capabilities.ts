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
import { optional, resolveCafeOneSubscriber } from './window.ts'

function encodeInterconnect(params: Readonly<Record<string, string>> | undefined) {
  const entries = Object.entries(params ?? {})
  if (entries.length === 0) {
    return { formDSTmpl: '', formDSData: '' }
  }
  const keys = entries.map(([key]) => key.trim())
  if (
    new Set(keys).size !== keys.length ||
    keys.includes('') ||
    entries.some(([key, value]) => key.includes('|') || value.includes('|'))
  ) {
    return undefined
  }
  return {
    formDSTmpl: `|${keys.join('|')}|`,
    formDSData: `|${entries.map(([, val]) => val).join('|')}|`,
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
  runners: { watchlist: unknown; query: unknown; udo: unknown },
): boolean | undefined {
  const watchlistId = trimmedText(request.watchlistId)
  const queryId = trimmedText(request.queryId)
  const personalFormId = trimmedText(request.personalFormId)
  const adhocJson = serializeAdhocQuery(request.adhocQueryJSON)
  const hasMode = request.mode !== undefined
  if (watchlistId) {
    const incompatible = [hasMode, personalFormId, queryId, adhocJson, formDSTmpl].some(Boolean)
    return (
      !incompatible && callHostFn(host, runners.watchlist, [appId, formId, version, watchlistId])
    )
  }
  if (personalFormId) {
    const incompatible = [hasMode, adhocJson, formDSTmpl].some(Boolean)
    return (
      !incompatible &&
      callHostFn(host, runners.udo, [appId, formId, version, '', queryId, personalFormId])
    )
  }
  if (queryId || adhocJson) {
    if (hasMode) {
      return false
    }
    return callHostFn(host, runners.query, [
      appId,
      formId,
      version,
      queryId,
      formDSTmpl,
      formDSData,
      adhocJson,
    ])
  }
  return undefined
}

function runner<T extends (...args: never[]) => unknown>(read: () => unknown): T | undefined {
  const fn = optional(read)
  return typeof fn === 'function' ? (fn as T) : undefined
}

function resolveAppRunner(
  host: EnterpriseOneHost,
  pageWindow: PageHelperWindow | undefined,
): ((request: E1AppLaunchRequest) => boolean) | undefined {
  const pageRunner = runner<PageHelperAppRunner>(() => pageWindow?.runE1App)
  const hostRunner = runner<E1AppRunner>(() => host.runE1App)
  const runners = {
    watchlist: runner(() => host.runE1AppFromWatchlist),
    query: runner(() => host.runE1AppWithQuery),
    udo: runner(() => host.runE1AppWithUDO),
  }
  if (!pageRunner && !hostRunner && !Object.values(runners).some(Boolean)) {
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
    const encoded = encodeInterconnect(request.params)
    if (!encoded) {
      return false
    }
    const { formDSTmpl, formDSData } = encoded
    try {
      const special = trySpecialAppLaunch(
        host,
        appId,
        formId,
        version,
        formDSTmpl,
        formDSData,
        request,
        runners,
      )
      if (special !== undefined) {
        return special
      }
      if (pageRunner !== undefined && request.mode === undefined) {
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
  const page = runner<E1UbeRunner>(() => pageWindow?.runE1UBE)
  const receiver = page ? pageWindow : host
  const fn = page ?? runner<E1UbeRunner>(() => host.runE1UBE)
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
  const page = runner<E1PageLauncher>(() => pageWindow?.launchE1Page)
  const receiver = page ? pageWindow : host
  const fn = page ?? runner<E1PageLauncher>(() => host.launchE1Page)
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
  const fn = runner<(cmd: string) => void>(() => host.doFastPath)
  if (fn === undefined) {
    return undefined
  }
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
  const fn = runner<(allow: boolean) => void>(() => host.setCloseMainWin)
  if (fn === undefined) {
    return undefined
  }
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
  key: 'getFormInterconnectById' | 'getFormInterconnectByDesc',
) {
  for (const source of [pageWindow, host]) {
    const reader = optional(() => source?.[key])
    if (source && typeof reader === 'function') {
      return { source, reader }
    }
  }
  return undefined
}

function resolveCafeOneReader(
  host: EnterpriseOneHost,
  pageWindow: PageHelperWindow | undefined,
): ((keyOrId: string, byDescription?: boolean) => string | undefined) | undefined {
  const id = pickCafeOneSource(host, pageWindow, 'getFormInterconnectById')
  const desc = pickCafeOneSource(host, pageWindow, 'getFormInterconnectByDesc')
  if (!id && !desc) {
    return undefined
  }
  const unavailable = () => false
  const pageCheck = optional(() => pageWindow?.formInterconnectAvailable, unavailable)
  const hostCheck = optional(() => host.formInterconnectAvailable, unavailable)
  return (keyOrId: string, byDescription = false): string | undefined => {
    const clean = keyOrId.trim()
    const selected = byDescription ? desc : id
    if (!selected || clean === '') {
      return undefined
    }
    const { source, reader } = selected
    try {
      const available = source === host ? hostCheck : pageCheck
      if (typeof available === 'function' && !(available as () => unknown).call(source)) {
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
  const fn = runner<(payload: Record<string, unknown>) => unknown>(() => host.sendEmailRequest)
  if (fn === undefined) {
    return undefined
  }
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
  const fn = runner<(payload: Record<string, unknown>) => unknown>(
    () => host.sendMeetingInviteRequest,
  )
  if (fn === undefined) {
    return undefined
  }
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
  target: PageHelperWindow | undefined,
): Partial<EnterpriseOne> {
  const caps: Record<string, unknown> = {}
  const pageWindow = target === host ? undefined : target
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
    optional(() => host.openMessageCenter),
    'openMessageCenter',
  )
  if (openMessageCenter !== undefined) {
    caps['openMessageCenter'] = () => openMessageCenter()
  }
  attachMessagingCapabilities(host, caps)
  const syncRecentReports = resolveSimpleShellCall(
    host,
    optional(() => host.syncRecentReports),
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
  const subscribeCafeOne = resolveCafeOneSubscriber(target)
  if (subscribeCafeOne !== undefined) {
    caps['subscribeCafeOneInterconnect'] = subscribeCafeOne
  }
  return caps as Partial<EnterpriseOne>
}
