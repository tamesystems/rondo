import type { HostOperatingContext } from '@tamesystems/rondo-stacks'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalString(
  record: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined | null {
  const value = record[key]
  if (value === undefined) {
    return undefined
  }
  if (typeof value !== 'string') {
    return null
  }
  return value
}

function parseAuthorizedBranches(
  value: unknown,
): HostOperatingContext['authorizedBranches'] | undefined | null {
  if (value === undefined) {
    return undefined
  }
  if (!Array.isArray(value)) {
    return null
  }
  const branches: Array<{ readonly code: string; readonly label?: string }> = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry['code'] !== 'string') {
      return null
    }
    const label = entry['label']
    if (label !== undefined && typeof label !== 'string') {
      return null
    }
    branches.push({ code: entry['code'], ...(label !== undefined ? { label } : {}) })
  }
  return branches
}

function parseStringList(value: unknown): readonly string[] | undefined | null {
  if (value === undefined) {
    return undefined
  }
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    return null
  }
  return value
}

function readHostUserInfo(host: object): Record<string, unknown> | undefined {
  const getUserInfo = (host as { readonly getUserInfo?: unknown }).getUserInfo
  if (typeof getUserInfo !== 'function') {
    return undefined
  }
  try {
    const info: unknown = (getUserInfo as () => unknown).call(host)
    return isRecord(info) ? info : undefined
  } catch {
    return undefined
  }
}

function parseOperatingContextRecord(
  record: Readonly<Record<string, unknown>>,
): HostOperatingContext | undefined {
  const branchPlant = readOptionalString(record, 'branchPlant')
  const employeeId = readOptionalString(record, 'employeeId')
  const workCenter = readOptionalString(record, 'workCenter')
  const authorizedBranches = parseAuthorizedBranches(record['authorizedBranches'])
  const entitlements = parseStringList(record['entitlements'])
  if (branchPlant === null || employeeId === null || workCenter === null) {
    return undefined
  }
  if (authorizedBranches === null || entitlements === null) {
    return undefined
  }
  const context: HostOperatingContext = {
    ...(branchPlant === undefined ? {} : { branchPlant }),
    ...(authorizedBranches === undefined ? {} : { authorizedBranches }),
    ...(entitlements === undefined ? {} : { entitlements }),
    ...(employeeId === undefined ? {} : { employeeId }),
    ...(workCenter === undefined ? {} : { workCenter }),
  }
  return Object.keys(context).length === 0 ? undefined : context
}

/** Reads optional host-owned operating context from the JAS `getUserInfo()` profile. */
export function readHostOperatingContext(host: object): HostOperatingContext | undefined {
  const info = readHostUserInfo(host)
  if (info === undefined) {
    return undefined
  }
  const nested = info['operatingContext']
  return parseOperatingContextRecord(isRecord(nested) ? nested : info)
}
