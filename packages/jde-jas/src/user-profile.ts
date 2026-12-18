import {
  describeError,
  type ActiveE1PageInfo,
  type EnterpriseUser,
  type UdoAuthority,
} from '@tamesystems/jde-ais'
import { JdeConfigurationError } from '@tamesystems/jde-wire'

import type { EnterpriseOneHost } from './types.ts'
import { isPlainRecord, optional } from './window.ts'

export function readOptionalText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value.trim() !== '' ? value : undefined
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return undefined
}

/** Name and environment are optional, so a problem with one never blocks the connection. */
function readOptional(host: EnterpriseOneHost, key: keyof EnterpriseOneHost): string | undefined {
  const read = optional(() => host[key])
  if (typeof read !== 'function') {
    return undefined
  }
  try {
    const value: unknown = (read as () => unknown).call(host)
    return typeof value === 'string' && value.trim() !== '' ? value : undefined
  } catch (error: unknown) {
    console.error('EnterpriseOne: an optional host value could not be read.', describeError(error))
    return undefined
  }
}

function readUserInfoRecord(host: EnterpriseOneHost): Record<string, unknown> | undefined {
  const getInfo = optional(() => host.getUserInfo)
  if (typeof getInfo !== 'function') {
    return undefined
  }
  try {
    const info: unknown = (getInfo as () => unknown).call(host)
    return isPlainRecord(info) && info['displayOnly'] !== true ? info : undefined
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
  throw new JdeConfigurationError(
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

function ownField(record: unknown, key: string): unknown {
  return optional(() =>
    isPlainRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined,
  )
}

function firstInfoText(
  info: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (info === undefined) {
    return undefined
  }
  for (const key of keys) {
    const raw = ownField(info, key)
    const val =
      typeof raw === 'string' || key === 'addressNumber' ? readOptionalText(raw) : undefined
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

function readShellUdoAuthority(shell: unknown): UdoAuthority | undefined {
  const create = ownField(shell, 'userHasCreateAuthority')
  const publish = ownField(shell, 'userHasPublishAuthority')
  const reserve = ownField(shell, 'userHasReserveAuthority')
  if (![create, publish, reserve].some((value) => typeof value === 'boolean')) {
    return undefined
  }
  return { canCreate: create === true, canPublish: publish === true, canReserve: reserve === true }
}

function readActiveE1Page(shell: unknown): ActiveE1PageInfo | undefined {
  const active = ownField(shell, 'activeE1page')
  const omwObjectName = readOptionalText(ownField(active, 'omwObjectName'))
  const prodCode = readOptionalText(ownField(active, 'prodCode'))
  const name = readOptionalText(ownField(active, 'name'))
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
  const shell = optional(() => host.CHP_SP)
  const menu = optional(() => host.jdeMenuParent)
  const pages = optional(() => host.e1pagesInfo)
  const notifications = optional(() => host.notificationsModel)
  const rtl = ownField(pages, 'isRTL')
  if (ownField(menu, 'isRtlEnabled') === true || rtl === true || rtl === 'true') {
    prefs['isRtl'] = true
  }
  const a11y =
    ownField(menu, 'isAccessibilityEnabled') === true ||
    ownField(notifications, 'userAccessibilityMode') === true
  if (a11y) {
    prefs['accessibilityMode'] = true
  }
  const authority = readShellUdoAuthority(shell)
  if (authority !== undefined) {
    prefs['udoAuthority'] = authority
  }
  const activePage = readActiveE1Page(shell)
  if (activePage !== undefined) {
    prefs['activePage'] = activePage
  }
  return prefs as Partial<EnterpriseUser>
}

/** Reads the signed-in profile in a single `getUserInfo()` call when available, falling back per getter. */
export function readEnterpriseUser(host: EnterpriseOneHost): EnterpriseUser {
  const info = readUserInfoRecord(host)
  const userId = readUserId(host, firstInfoText(info, ['userId']))
  const userName = firstInfoText(info, ['fullName']) ?? readOptional(host, 'getUserName')
  const environment = firstInfoText(info, ['env']) ?? readOptional(host, 'getEnvironment')
  const role =
    firstInfoText(info, ['role']) ??
    readOptional(host, 'getLoginRole') ??
    readOptional(host, 'getRole')
  return {
    userId,
    ...(userName === undefined ? {} : { userName }),
    ...(environment === undefined ? {} : { environment }),
    ...(role === undefined ? {} : { role }),
    ...readProfileExtras(info),
    ...readShellUiPreferences(host),
  }
}
