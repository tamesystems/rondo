// Build-time and dev-server AIS proxy settings, parsed once so bad values fail the build instead of
// shipping to users.

/** One canonical form, because the client appends to this and the proxy strips it. */
const PROXY_PATH = /^(\/[\w-]+)+$/

export type Environment = Readonly<Record<string, string | undefined>>

export function readSetting(environment: Environment, name: string): string | undefined {
  const text = environment[name]?.trim()
  return text === '' ? undefined : text
}

export function parseLink(environment: Environment, name: string): string | undefined {
  const text = readSetting(environment, name)
  if (text === undefined) {
    return undefined
  }
  if (!/^https?:\/\//i.test(text) || !URL.canParse(text)) {
    throw new Error(`${name} must be an http or https URL`)
  }
  return text
}

export function parseProxyPath(environment: Environment): string | undefined {
  const path = readSetting(environment, 'VITE_AIS_PROXY_PATH')
  if (path !== undefined && !PROXY_PATH.test(path)) {
    throw new Error('VITE_AIS_PROXY_PATH must look like /ais, with no trailing slash')
  }
  return path
}

export interface DevProxy {
  readonly path: string
  readonly target: string
  readonly insecureTls: boolean
  readonly auth: string | undefined
}

/** Server-side settings for `vp dev`. These never reach the bundle. */
export function parseDevProxy(environment: Environment): DevProxy | undefined {
  const path = parseProxyPath(environment)
  if (path === undefined) {
    return undefined
  }
  const target = parseLink(environment, 'AIS_URL')
  if (target === undefined) {
    throw new Error('VITE_AIS_PROXY_PATH needs AIS_URL, or requests go nowhere')
  }
  const username = readSetting(environment, 'AIS_USERNAME')
  // Verbatim: spaces can be part of a password, so this one setting isn't trimmed.
  const password = environment.AIS_PASSWORD
  const hasPassword = password !== undefined && password !== ''
  if (username !== undefined && !hasPassword) {
    throw new Error('AIS_USERNAME needs AIS_PASSWORD')
  }
  if (username === undefined && hasPassword) {
    throw new Error('AIS_PASSWORD needs AIS_USERNAME')
  }
  const tls = readSetting(environment, 'AIS_INSECURE_TLS') ?? 'false'
  if (tls !== 'true' && tls !== 'false') {
    throw new Error('AIS_INSECURE_TLS must be true or false')
  }
  const auth = username === undefined ? undefined : `${username}:${password}`
  return { path, target, insecureTls: tls === 'true', auth }
}
