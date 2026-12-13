import {
  describeError,
  type ActiveE1PageInfo,
  type EnterpriseUser,
  type UdoAuthority,
} from '@tamesystems/jde-ais'
import { JdeConfigurationError } from '@tamesystems/jde-wire'

import type { EnterpriseOneHost } from './types.ts'
import { isPlainRecord } from './window.ts'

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
function readOptional(host: EnterpriseOneHost, read: unknown): string | undefined {
  if (typeof read !== 'function') {
    return undefined
  }
  try {
    const value: unknown = (read as () => unknown).call(host)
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
    const info: unknown = (host.getUserInfo as () => unknown).call(host)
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
  const canCreate = host.CHP_SP['userHasCreateAuthority'] === true
  const canPublish = host.CHP_SP['userHasPublishAuthority'] === true
  const canReserve = host.CHP_SP['userHasReserveAuthority'] === true
  if (
    host.CHP_SP['userHasCreateAuthority'] === undefined &&
    host.CHP_SP['userHasPublishAuthority'] === undefined &&
    host.CHP_SP['userHasReserveAuthority'] === undefined
  ) {
    return undefined
  }
  return { canCreate, canPublish, canReserve }
}

function readActiveE1Page(host: EnterpriseOneHost): ActiveE1PageInfo | undefined {
  if (!isPlainRecord(host.CHP_SP) || !isPlainRecord(host.CHP_SP['activeE1page'])) {
    return undefined
  }
  const active = host.CHP_SP['activeE1page']
  const omwObjectName = readOptionalText(active['omwObjectName'])
  const prodCode = readOptionalText(active['prodCode'])
  const name = readOptionalText(active['name'])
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
    (isPlainRecord(host.jdeMenuParent) && host.jdeMenuParent['isRtlEnabled'] === true) ||
    (isPlainRecord(host.e1pagesInfo) &&
      (host.e1pagesInfo['isRTL'] === true || host.e1pagesInfo['isRTL'] === 'true'))
  if (rtl) {
    prefs['isRtl'] = true
  }
  const a11y =
    (isPlainRecord(host.jdeMenuParent) && host.jdeMenuParent['isAccessibilityEnabled'] === true) ||
    (isPlainRecord(host.notificationsModel) &&
      host.notificationsModel['userAccessibilityMode'] === true)
  if (a11y) {
    prefs['accessibilityMode'] = true
  }
  const authority = readShellUdoAuthority(host)
  if (authority !== undefined) {
    prefs['udoAuthority'] = authority
  }
  const activePage = readActiveE1Page(host)
  if (activePage !== undefined) {
    prefs['activePage'] = activePage
  }
  return prefs as Partial<EnterpriseUser>
}

/** Reads the signed-in profile in a single `getUserInfo()` call when available, falling back per getter. */
export function readEnterpriseUser(host: EnterpriseOneHost): EnterpriseUser {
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
