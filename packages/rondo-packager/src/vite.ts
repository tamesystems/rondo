import { execFile } from 'node:child_process'
import { loadEnv, type Plugin, type ProxyOptions } from 'vite-plus'

import { parseDevProxy, type Environment } from '@tamesystems/rondo-host'

import { readBuildVersion, UNKNOWN_VERSION } from './build-version.ts'
import {
  createStudioConnectMiddleware,
  createStudioGatewayHandler,
  type StudioGatewayAuditRecord,
  type StudioGatewayOptions,
  type StudioGatewayRequest,
  type StudioGatewayResponse,
} from './studio-gateway.ts'

export {
  createStudioConnectMiddleware,
  createStudioGatewayHandler,
  type StudioGatewayAuditRecord,
  type StudioGatewayOptions,
  type StudioGatewayRequest,
  type StudioGatewayResponse,
}

/** Mounts the same-origin Orchestrator Studio Gateway on Vite dev and preview servers. */
export function studioGatewayPlugin(options: StudioGatewayOptions): Plugin {
  return {
    name: 'e1-pages:studio-gateway',
    configureServer(server) {
      server.middlewares.use(createStudioConnectMiddleware(options))
    },
    configurePreviewServer(server) {
      server.middlewares.use(createStudioConnectMiddleware(options))
    },
  }
}

function readTrimmedEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
  fallback = '',
): string {
  const val = env[key]?.trim() ?? ''
  return val !== '' ? val : fallback
}

function isEnabledFlag(value: string): boolean {
  const lower = value.toLowerCase()
  return lower === 'true' || lower === '1'
}

function isLocalhostEndpoint(urlStr: string): boolean {
  try {
    const { hostname } = new URL(urlStr)
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1'
  } catch {
    return false
  }
}

function parseCurlResponse(stdout: string): Response {
  let sep = stdout.indexOf('\r\n\r\n')
  let rest = stdout
  // Skip interim 100 Continue header blocks if present.
  while (sep >= 0 && rest.startsWith('HTTP/1.1 100')) {
    rest = rest.slice(sep + 4)
    sep = rest.indexOf('\r\n\r\n')
  }
  const rawHeaders = sep >= 0 ? rest.slice(0, sep) : ''
  const body = sep >= 0 ? rest.slice(sep + 4) : rest
  const lines = rawHeaders.split('\r\n')
  const statusLine = lines[0] ?? 'HTTP/1.1 502'
  const status = Number(statusLine.split(' ')[1] ?? '502') || 502
  const resHeaders = new Headers()
  for (const line of lines.slice(1)) {
    const idx = line.indexOf(':')
    if (idx > 0) {
      resHeaders.append(line.slice(0, idx).trim(), line.slice(idx + 1).trim())
    }
  }
  return new Response(body, { status, headers: resHeaders })
}

function resolveFetchUrl(input: string | URL | Request): string {
  if (typeof input === 'string') {
    return input
  }
  return input instanceof URL ? input.href : input.url
}

function createLocalhostDevFetch(): typeof globalThis.fetch {
  return (input, init) => {
    const url = resolveFetchUrl(input)
    const method = (init?.method ?? 'GET').toUpperCase()
    const args = ['-sS', '-k', '-i', '-X', method]
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => {
        args.push('-H', `${key}: ${value}`)
      })
    }
    if (typeof init?.body === 'string' && method !== 'GET' && method !== 'HEAD') {
      args.push('--data-raw', init.body)
    }
    args.push(url)
    return new Promise((resolve, reject) => {
      execFile('curl', args, { maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
        if (err) {
          reject(err)
          return
        }
        resolve(parseCurlResponse(stdout))
      })
    })
  }
}

/**
 * Parses `E1_STUDIO_*` (or `AIS_URL`) env variables into `StudioGatewayOptions`, returning
 * `undefined` when no upstream Studio/AIS URL is configured.
 */
export function parseStudioGatewayEnv(
  env: Readonly<Record<string, string | undefined>>,
): StudioGatewayOptions | undefined {
  const upstreamBaseUrl = readTrimmedEnv(env, 'E1_STUDIO_URL', readTrimmedEnv(env, 'AIS_URL'))
  if (upstreamBaseUrl === '') {
    return undefined
  }
  const environment = readTrimmedEnv(env, 'E1_STUDIO_ENV', readTrimmedEnv(env, 'AIS_ENV', 'JDV920'))
  const username = readTrimmedEnv(env, 'AIS_USERNAME')
  const password = env['AIS_PASSWORD'] ?? ''
  const insecureTls = isEnabledFlag(readTrimmedEnv(env, 'AIS_INSECURE_TLS'))
  return {
    upstreamBaseUrl,
    environment,
    mountPath: readTrimmedEnv(env, 'E1_STUDIO_MOUNT_PATH', '/api/studio'),
    allowWrites: isEnabledFlag(readTrimmedEnv(env, 'E1_STUDIO_ALLOW_WRITES')),
    allowInsecureHttp: insecureTls,
    ...(insecureTls && isLocalhostEndpoint(upstreamBaseUrl)
      ? { fetch: createLocalhostDevFetch() }
      : {}),
    ...(username !== '' && password !== '' ? { devAuth: { username, password, environment } } : {}),
  }
}

/**
 * Optional dev/preview Orchestrator Studio Gateway plugin loaded from `.env.local`.
 * Returns `undefined` when neither `E1_STUDIO_URL` nor `AIS_URL` is set.
 */
export function studioGatewayFromEnv(mode: string, envDirs: readonly string[]): Plugin | undefined {
  const env: Record<string, string> = {}
  for (const directory of envDirs) {
    Object.assign(env, loadEnv(mode, directory, ''))
  }
  const options = parseStudioGatewayEnv(env)
  return options === undefined ? undefined : studioGatewayPlugin(options)
}

/**
 * Optional dev-only AIS proxy. With settings in `.env.local`, `vp dev` forwards
 * `VITE_AIS_PROXY_PATH/<orchestration>` to `<AIS_URL>/jderest/orchestrator/<orchestration>` and
 * adds Basic auth server-side, so credentials never reach the bundle.
 */
export function aisProxy(
  mode: string,
  envDirs: readonly string[],
  validateEnv?: (env: Environment) => void,
): Record<string, ProxyOptions> {
  const env: Record<string, string> = {}
  for (const directory of envDirs) {
    Object.assign(env, loadEnv(mode, directory, ''))
  }
  validateEnv?.(env)
  const proxy = parseDevProxy(env)
  if (proxy === undefined) {
    return {}
  }
  const { path, target, insecureTls, auth } = proxy
  return {
    [path]: {
      target,
      changeOrigin: true,
      secure: !insecureTls,
      ...(auth === undefined ? {} : { auth }),
      rewrite: (url) => {
        const suffix = url.slice(path.length)
        if (suffix.startsWith('/__jderest/')) {
          return `/jderest${suffix.slice('/__jderest'.length)}`
        }
        return `/jderest/orchestrator${suffix}`
      },
    },
  }
}

/**
 * Read once per config, so the page, its `home.html`, and the package named after it all agree. A
 * build fails on a bad release tag; dev and tests carry on as unknown, which packaging refuses.
 */
export function buildVersion(command: 'build' | 'serve', repoRoot: string, label: string): string {
  try {
    return readBuildVersion(repoRoot)
  } catch (error: unknown) {
    if (command === 'build') {
      throw error
    }
    console.error(`${label}: no build version. ${String(error)}`)
    return UNKNOWN_VERSION
  }
}

/**
 * Stamps the version into the page's head, where EnterpriseOne's Download of a deployed page still
 * shows it. It goes in `home.html` because the upload's default list has no type for a version file.
 */
export function versionMeta(page: string, version: string): Plugin {
  if (!/^[0-9A-Za-z.+-]+$/.test(version)) {
    throw new Error(`"${version}" isn't a version that can go in an HTML attribute.`)
  }
  return {
    name: `e1-pages:${page}-version-meta`,
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { name: `${page}-version`, content: version }, injectTo: 'head' },
    ],
  }
}

/** EnterpriseOne opens `home.html` at the root of a Classic Page zip; `vp dev` keeps `index.html`. */
export function classicPageEntry(): Plugin {
  return {
    name: 'e1-pages:classic-page-entry',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const entry = bundle['index.html']
      if (entry?.type !== 'asset') {
        return this.error('The build produced no index.html to rename.')
      }
      delete bundle['index.html']
      this.emitFile({ type: 'asset', fileName: 'home.html', source: entry.source })
    },
  }
}
