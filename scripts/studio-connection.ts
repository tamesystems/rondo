import { resolve } from 'node:path'

import {
  connectLiveTargetEnvClient,
  createOfflineStudioClient,
  createOfflineTargetEnvClient,
  readStudioComponentTree,
  type ConnectLiveTargetEnvOptions,
  type StudioComponentId,
  type StudioReadClient,
} from '../packages/rondo-orchestrator/src/core.ts'
import { isLocalhostHttpUrl, parseDotEnvFile, resolveLocalhostFetch } from './live-jde-transport.ts'

// Read-only Studio connection and provenance shared by the Orchestrator CLI and MCP server.
// Live data needs complete E1_STUDIO_* (or AIS_*) settings; sample data must be asked for.

export type StudioProvenance = 'live' | 'sample'

export interface StudioRuntime {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly fetch?: ConnectLiveTargetEnvOptions['fetch']
}

export interface StudioConnectionInfo {
  readonly origin: string
  readonly environment: string
  /** False for a pre-issued token: AIS never confirmed which environment it belongs to. */
  readonly environmentConfirmed?: boolean
}

/** Stamp for analysis of caller-supplied input or local files, which reads nothing from JDE. */
export function localStamp(origin: 'local-input' | 'local-workspace') {
  return { provenance: 'sample' as const, connection: { origin, environment: 'none' } }
}

/** Removes every password and token seen so far from diagnostic text. */
export function createRedactor() {
  const secrets = new Set<string>()
  return {
    add(secret: string | undefined): void {
      if (secret) {
        secrets.add(secret)
      }
    },
    message(caught: unknown): string {
      let text = caught instanceof Error ? caught.message : String(caught)
      for (const secret of secrets) {
        text = text
          .replaceAll(secret, '[redacted]')
          .replaceAll(JSON.stringify(secret).slice(1, -1), '[redacted]')
      }
      return text
    },
  }
}

export type Redactor = ReturnType<typeof createRedactor>

export interface OpenStudioRequest {
  readonly sample: boolean
  readonly runtime: StudioRuntime
  readonly redactor: Redactor
  /** Read a second environment (on the same or another AIS host), for comparison. */
  readonly targetEnvironment?: string | undefined
  /** Optional separate target AIS host URL when comparing across distinct servers. */
  readonly targetEndpoint?: string | undefined
}

export interface StudioConnection {
  readonly client: StudioReadClient
  readonly provenance: StudioProvenance
  readonly connection: StudioConnectionInfo
  readonly disconnect: () => Promise<void>
}

/**
 * Loads `.env.local` defaults beneath explicit process environment variables for CLI entrypoints.
 * Explicit `processEnv` entries always take precedence, and tests injecting `runtime.env` bypass it.
 */
export function loadCliStudioEnv(
  processEnv: Readonly<Record<string, string | undefined>> = process.env,
  dotEnvPath: string = resolve('.env.local'),
): Record<string, string | undefined> {
  const fileEnv = parseDotEnvFile(dotEnvPath)
  const merged: Record<string, string | undefined> = { ...fileEnv }
  for (const [key, value] of Object.entries(processEnv)) {
    if (value !== undefined) {
      merged[key] = value
    }
  }
  return merged
}

function setting(env: StudioRuntime['env'], name: string): string | undefined {
  return env[`E1_STUDIO_${name}`]?.trim() || env[`AIS_${name}`]?.trim() || undefined
}

/** Passwords are used exactly as given: no trimming. */
function rawPassword(env: StudioRuntime['env']): string | undefined {
  return env['E1_STUDIO_PASSWORD'] || env['AIS_PASSWORD'] || undefined
}

function targetSetting(env: StudioRuntime['env'], name: string): string | undefined {
  return env[`E1_STUDIO_TARGET_${name}`]?.trim() || env[`AIS_TARGET_${name}`]?.trim() || undefined
}

function targetPassword(env: StudioRuntime['env']): string | undefined {
  return env['E1_STUDIO_TARGET_PASSWORD'] || env['AIS_TARGET_PASSWORD'] || undefined
}

function readLiveSettings({ env }: StudioRuntime) {
  const settings = {
    endpoint: setting(env, 'URL'),
    environment: setting(env, 'ENV'),
    username: setting(env, 'USERNAME'),
    password: rawPassword(env),
    token: setting(env, 'TOKEN'),
    role: setting(env, 'ROLE'),
  }
  const { endpoint, environment, username, password, token } = settings
  const missing = Object.entries({
    'E1_STUDIO_URL (or AIS_URL)': endpoint,
    'E1_STUDIO_ENV (or AIS_ENV)': environment,
    'E1_STUDIO_USERNAME (or AIS_USERNAME)': username,
    'E1_STUDIO_PASSWORD or E1_STUDIO_TOKEN (or the AIS_ names)': password || token,
  }).flatMap(([name, value]) => (value ? [] : [name]))
  if (!endpoint || !environment || !username || missing.length > 0) {
    throw new Error(
      `Live Studio connection is not configured. Set ${missing.join(', ')}, or ask for sample data (CLI --sample, MCP sample: true).`,
    )
  }
  if (!/^https?:\/\//i.test(endpoint)) {
    throw new Error('E1_STUDIO_URL (or AIS_URL) must be a full https:// address.')
  }
  return { ...settings, endpoint, environment, username }
}

function resolveTargetOverrides(
  env: StudioRuntime['env'],
  targetEndpoint: string | undefined,
  base: ReturnType<typeof readLiveSettings>,
) {
  const endpoint = targetEndpoint?.trim() || targetSetting(env, 'URL') || base.endpoint
  if (!/^https?:\/\//i.test(endpoint)) {
    throw new Error('Target AIS URL must be a full https:// address.')
  }
  return {
    endpoint,
    username: targetSetting(env, 'USERNAME') || base.username,
    password: targetPassword(env) || base.password,
    role: targetSetting(env, 'ROLE') || base.role,
  }
}

function liveOptions(request: OpenStudioRequest): ConnectLiveTargetEnvOptions {
  const { targetEnvironment, targetEndpoint, redactor, runtime } = request
  redactor.add(rawPassword(runtime.env))
  redactor.add(targetPassword(runtime.env))
  redactor.add(setting(runtime.env, 'TOKEN'))
  const base = readLiveSettings(runtime)
  const isTarget = targetEnvironment !== undefined || targetEndpoint !== undefined
  const resolved = isTarget ? resolveTargetOverrides(runtime.env, targetEndpoint, base) : base
  if (isTarget && !resolved.password) {
    throw new Error(
      `A pre-issued token only works in one environment. Set E1_STUDIO_PASSWORD (or E1_STUDIO_TARGET_PASSWORD) to read ${targetEnvironment ?? resolved.endpoint}.`,
    )
  }
  const usePassword = isTarget || !base.token
  return {
    endpoint: resolved.endpoint,
    environment: targetEnvironment ?? base.environment,
    username: resolved.username,
    role: resolved.role,
    ...(usePassword ? { password: resolved.password } : { token: base.token }),
    // Cleartext is for this machine only, matched on the whole host name.
    allowInsecureHttp: isLocalhostHttpUrl(resolved.endpoint),
  }
}

function headerEntries(headers: object): readonly [string, unknown][] {
  if (Array.isArray(headers)) {
    return headers.filter(
      (entry): entry is [string, unknown] => Array.isArray(entry) && typeof entry[0] === 'string',
    )
  }
  return Object.entries(headers as Record<string, unknown>)
}

function readHeaderCaseInsensitive(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') {
    return undefined
  }
  if ('get' in headers && typeof headers.get === 'function') {
    const value: unknown = (headers as { get(key: string): unknown }).get(name)
    return typeof value === 'string' && value !== '' ? value : undefined
  }
  const wanted = name.toLowerCase()
  const match = headerEntries(headers).find(
    ([key, value]) => key.toLowerCase() === wanted && typeof value === 'string' && value !== '',
  )
  return match ? (match[1] as string) : undefined
}

function recordTokenFromBody(body: unknown, redactor: Redactor): void {
  if (!body || typeof body !== 'object') {
    return
  }
  const record = body as Record<string, unknown>
  if (typeof record['token'] === 'string') {
    redactor.add(record['token'])
  }
  const userInfo = record['userInfo']
  if (userInfo && typeof userInfo === 'object') {
    const token = (userInfo as Record<string, unknown>)['token']
    if (typeof token === 'string') {
      redactor.add(token)
    }
  }
}

interface CloneableResponse {
  clone(): { json(): Promise<unknown> }
}

/** Selects the fetch transport for a Studio endpoint, allowing opt-in insecure TLS on loopback only. */
export function resolveStudioFetch(
  endpoint: string,
  runtime: StudioRuntime,
): NonNullable<StudioRuntime['fetch']> {
  if (runtime.fetch) {
    return runtime.fetch
  }
  const insecureLocalTls = setting(runtime.env, 'INSECURE_TLS')?.toLowerCase() === 'true'
  return resolveLocalhostFetch(endpoint, insecureLocalTls) as NonNullable<StudioRuntime['fetch']>
}

/** Records the session token AIS issues, so later diagnostics can redact it. */
export function trackTokens(runtime: StudioRuntime, redactor: Redactor, endpoint?: string) {
  const send = endpoint
    ? resolveStudioFetch(endpoint, runtime)
    : (runtime.fetch ?? (globalThis.fetch as NonNullable<StudioRuntime['fetch']>))
  const tracked: NonNullable<StudioRuntime['fetch']> = async (url, init) => {
    redactor.add(readHeaderCaseInsensitive(init?.headers, 'jde-AIS-Auth'))
    const response = await send.call(globalThis, url, init)
    if (
      typeof url === 'string' &&
      /\/tokenrequest(?:\?|$)/i.test(url) &&
      typeof (response as unknown as { clone?: unknown }).clone === 'function'
    ) {
      try {
        const cloned = (response as unknown as CloneableResponse).clone()
        recordTokenFromBody(await cloned.json(), redactor)
      } catch {
        // Non-JSON or unreadable login bodies are handled by the caller.
      }
    }
    return response
  }
  return tracked
}

export async function openStudio(request: OpenStudioRequest): Promise<StudioConnection> {
  if (request.sample) {
    const client = request.targetEnvironment
      ? createOfflineTargetEnvClient(request.targetEnvironment)
      : createOfflineStudioClient()
    return {
      client,
      provenance: 'sample',
      connection: { origin: client.endpoint, environment: client.environment },
      disconnect: async () => {},
    }
  }
  const options = liveOptions(request)
  const live = await connectLiveTargetEnvClient({
    ...options,
    fetch: trackTokens(request.runtime, request.redactor, options.endpoint),
  })
  return {
    client: live.client,
    provenance: 'live',
    connection: {
      origin: live.client.endpoint,
      environment: live.client.environment,
      environmentConfirmed: live.environmentConfirmed,
    },
    disconnect: live.disconnect,
  }
}

/** Reads each family's tree, keeping its coverage so a partial read is never silent. */
export async function readCatalog(client: StudioReadClient, families: Iterable<StudioComponentId>) {
  const trees = []
  for (const componentId of families) {
    trees.push({ componentId, ...(await readStudioComponentTree(client, componentId)) })
  }
  const coverage = trees.map((tree) => tree.coverage)
  return { trees, coverage, complete: coverage.every((row) => row.diagnostic === '') }
}
