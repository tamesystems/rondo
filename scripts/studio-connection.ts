import {
  connectLiveTargetEnvClient,
  createOfflineStudioClient,
  createOfflineTargetEnvClient,
  readStudioComponentTree,
  type ConnectLiveTargetEnvOptions,
  type StudioComponentId,
  type StudioReadClient,
} from '../packages/rondo-orchestrator/src/core.ts'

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
  /** Read a second environment on the same server, for comparison. */
  readonly targetEnvironment?: 'JPY920' | 'JPD920' | undefined
}

export interface StudioConnection {
  readonly client: StudioReadClient
  readonly provenance: StudioProvenance
  readonly connection: StudioConnectionInfo
  readonly disconnect: () => Promise<void>
}

function setting(env: StudioRuntime['env'], name: string): string | undefined {
  return env[`E1_STUDIO_${name}`]?.trim() || env[`AIS_${name}`]?.trim() || undefined
}

/** Passwords are used exactly as given: no trimming. */
function rawPassword(env: StudioRuntime['env']): string | undefined {
  return env['E1_STUDIO_PASSWORD'] || env['AIS_PASSWORD'] || undefined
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

function liveOptions(request: OpenStudioRequest): ConnectLiveTargetEnvOptions {
  const { targetEnvironment, redactor, runtime } = request
  redactor.add(rawPassword(runtime.env))
  redactor.add(setting(runtime.env, 'TOKEN'))
  const { endpoint, environment, username, password, token, role } = readLiveSettings(runtime)
  if (targetEnvironment && !password) {
    throw new Error(
      `A pre-issued token only works in one environment. Set E1_STUDIO_PASSWORD to read ${targetEnvironment}.`,
    )
  }
  const usePassword = targetEnvironment !== undefined || !token
  return {
    endpoint,
    environment: targetEnvironment ?? environment,
    username,
    role,
    ...(usePassword ? { password } : { token }),
    // Cleartext is for this machine only, matched on the whole host name.
    allowInsecureHttp: /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(endpoint),
  }
}

/** Records the session token AIS issues, so later diagnostics can redact it. */
function trackTokens(runtime: StudioRuntime, redactor: Redactor) {
  const send = runtime.fetch ?? (globalThis.fetch as NonNullable<StudioRuntime['fetch']>)
  const tracked: NonNullable<StudioRuntime['fetch']> = (url, init) => {
    const headers = init?.headers as Readonly<Record<string, string>> | undefined
    redactor.add(headers?.['jde-AIS-Auth'])
    return send.call(globalThis, url, init)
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
  const live = await connectLiveTargetEnvClient({
    ...liveOptions(request),
    fetch: trackTokens(request.runtime, request.redactor),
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
