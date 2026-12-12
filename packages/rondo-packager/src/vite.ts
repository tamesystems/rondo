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

/** Mounts the same-origin Orchestrator Studio Gateway on Vite dev/preview servers. */
export function studioGatewayPlugin(options: StudioGatewayOptions): Plugin {
  return {
    name: 'e1-pages:studio-gateway',
    configureServer(server) {
      server.middlewares.use(createStudioConnectMiddleware(options))
    },
  }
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
