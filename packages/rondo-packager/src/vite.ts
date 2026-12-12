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
  return {
    upstreamBaseUrl,
    environment: readTrimmedEnv(env, 'E1_STUDIO_ENV', 'JDV920'),
    mountPath: readTrimmedEnv(env, 'E1_STUDIO_MOUNT_PATH', '/api/studio'),
    allowWrites: isEnabledFlag(readTrimmedEnv(env, 'E1_STUDIO_ALLOW_WRITES')),
    allowInsecureHttp: isEnabledFlag(readTrimmedEnv(env, 'AIS_INSECURE_TLS')),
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
      rewrite: (url) => `/jderest/orchestrator${url.slice(path.length)}`,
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
