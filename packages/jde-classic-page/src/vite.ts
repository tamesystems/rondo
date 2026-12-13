import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { resolveBuildVersion, UNKNOWN_VERSION } from './build-version.ts'
import { CLASSIC_PAGE_ENTRY_FILE } from './classic-page.ts'

// Vite plugins and dev-server AIS proxy helpers for JD Edwards EnterpriseOne Classic Pages.
// Structural plugin types keep emitted `.d.mts` free of Vite internals and compatible with both
// `vite` (>=6) and `vite-plus`.

const PROXY_PATH_RE = /^(\/[\w-]+)+$/
const SAFE_PAGE_RE = /^[a-z][a-z0-9-]*$/
const SAFE_VERSION_ATTR_RE = /^[0-9A-Za-z.+-]+$/

/**
 * Environment variable lookup map used when parsing AIS dev proxy settings.
 *
 * @public
 */
export type EnvRecord = Readonly<Record<string, string | undefined>>

/**
 * Parsed server-side AIS dev proxy configuration.
 *
 * @public
 */
export interface DevProxyConfig {
  readonly path: string
  readonly target: string
  readonly insecureTls: boolean
  readonly auth: string | undefined
}

/**
 * Structural subset of Vite's `ProxyOptions` compatible with both `vite` and `vite-plus`.
 *
 * @public
 */
export interface ViteProxyOptions {
  readonly target: string
  readonly changeOrigin?: boolean
  readonly secure?: boolean
  readonly auth?: string
  readonly rewrite?: (path: string) => string
}

/**
 * Structural subset of Vite's `HtmlTagDescriptor` returned by `transformIndexHtml`.
 *
 * @public
 */
export interface ClassicPageHtmlTagDescriptor {
  readonly tag: string
  readonly attrs?: Record<string, string | boolean | undefined>
  readonly injectTo?: 'head' | 'body' | 'head-prepend' | 'body-prepend'
}

/**
 * Structural subset of Rollup/Vite's emitted bundle entries inspected by `generateBundle`.
 *
 * @public
 */
export interface ClassicPageBundleAsset {
  readonly type: 'asset' | 'chunk'
  readonly source?: string | Uint8Array
}

/**
 * Structural subset of Rollup/Vite's `PluginContext` used by `classicPageEntry`.
 *
 * @public
 */
export interface ClassicPagePluginContext {
  error(message: string): never
  emitFile(file: {
    readonly type: 'asset'
    readonly fileName: string
    readonly source: string | Uint8Array
  }): string
}

/**
 * Structural Vite plugin interface compatible with both `vite` and `vite-plus`.
 *
 * @public
 */
export interface ClassicPageVitePlugin {
  readonly name: string
  readonly apply?: 'build' | 'serve'
  readonly enforce?: 'pre' | 'post'
  readonly transformIndexHtml?: () => ClassicPageHtmlTagDescriptor[]
  readonly generateBundle?: (
    this: ClassicPagePluginContext,
    options: unknown,
    bundle: Record<string, ClassicPageBundleAsset>,
  ) => void
}

/**
 * Options for `classicPageEntry`.
 *
 * @public
 */
export interface ClassicPageEntryOptions {
  readonly sourceEntry?: string | undefined
  readonly entryFile?: string | undefined
}

/**
 * Options for `classicPagePlugin`.
 *
 * @public
 */
export interface ClassicPagePluginOptions extends ClassicPageEntryOptions {
  readonly page?: string | undefined
  readonly version?: string | undefined
}

function readSetting(env: EnvRecord, name: string): string | undefined {
  const text = env[name]?.trim()
  return text === '' ? undefined : text
}

function parseHttpUrl(env: EnvRecord, name: string): string | undefined {
  const text = readSetting(env, name)
  if (text === undefined) {
    return undefined
  }
  if (!/^https?:\/\//i.test(text) || !URL.canParse(text)) {
    throw new Error(`${name} must be an http or https URL`)
  }
  return text
}

/**
 * Validates and extracts `VITE_AIS_PROXY_PATH` (e.g. `/ais`), throwing on trailing slashes or
 * invalid path characters.
 *
 * @public
 */
export function parseProxyPath(env: EnvRecord): string | undefined {
  const path = readSetting(env, 'VITE_AIS_PROXY_PATH')
  if (path !== undefined && !PROXY_PATH_RE.test(path)) {
    throw new Error('VITE_AIS_PROXY_PATH must look like /ais, with no trailing slash')
  }
  return path
}

/**
 * Parses server-side AIS dev proxy settings (`VITE_AIS_PROXY_PATH`, `AIS_URL`, `AIS_USERNAME`,
 * `AIS_PASSWORD`, `AIS_INSECURE_TLS`) so credentials stay out of browser bundles.
 *
 * @public
 */
export function parseDevProxy(env: EnvRecord): DevProxyConfig | undefined {
  const path = parseProxyPath(env)
  if (path === undefined) {
    return undefined
  }
  const target = parseHttpUrl(env, 'AIS_URL')
  if (target === undefined) {
    throw new Error('VITE_AIS_PROXY_PATH needs AIS_URL, or requests go nowhere')
  }
  const username = readSetting(env, 'AIS_USERNAME')
  const password = env['AIS_PASSWORD']
  const hasPassword = password !== undefined && password !== ''
  if (username !== undefined && !hasPassword) {
    throw new Error('AIS_USERNAME needs AIS_PASSWORD')
  }
  if (username === undefined && hasPassword) {
    throw new Error('AIS_PASSWORD needs AIS_USERNAME')
  }
  const tls = readSetting(env, 'AIS_INSECURE_TLS') ?? 'false'
  if (tls !== 'true' && tls !== 'false') {
    throw new Error('AIS_INSECURE_TLS must be true or false')
  }
  const auth = username === undefined ? undefined : `${username}:${password}`
  return { path, target, insecureTls: tls === 'true', auth }
}

function parseDotEnvValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replaceAll('\\n', '\n')
      .replaceAll('\\r', '\r')
      .replaceAll('\\"', '"')
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1)
  }
  const commentIndex = trimmed.indexOf(' #')
  return commentIndex >= 0 ? trimmed.slice(0, commentIndex).trim() : trimmed
}

function parseDotEnvContent(content: string): Record<string, string> {
  const parsed: Record<string, string> = {}
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) {
      continue
    }
    const stripped = line.startsWith('export ') ? line.slice('export '.length).trim() : line
    const eqIndex = stripped.indexOf('=')
    if (eqIndex <= 0) {
      continue
    }
    const key = stripped.slice(0, eqIndex).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue
    }
    parsed[key] = parseDotEnvValue(stripped.slice(eqIndex + 1))
  }
  return parsed
}

/**
 * Loads `.env`, `.env.local`, `.env.<mode>`, and `.env.<mode>.local` across `envDirs` in Vite's
 * precedence order and overlays `processEnv` on top.
 *
 * @public
 */
export function loadDotEnvFiles(
  mode: string,
  envDirs: readonly string[],
  processEnv: EnvRecord = process.env,
): Record<string, string> {
  const fileNames = ['.env', '.env.local', `.env.${mode}`, `.env.${mode}.local`]
  const merged: Record<string, string> = {}
  for (const directory of envDirs) {
    for (const fileName of fileNames) {
      const fullPath = join(directory, fileName)
      if (existsSync(fullPath)) {
        Object.assign(merged, parseDotEnvContent(readFileSync(fullPath, 'utf8')))
      }
    }
  }
  for (const [key, value] of Object.entries(processEnv)) {
    if (value !== undefined) {
      merged[key] = value
    }
  }
  return merged
}

/**
 * Builds a Vite `server.proxy` map from an already-loaded `EnvRecord`, forwarding
 * `VITE_AIS_PROXY_PATH/<orchestration>` to `<AIS_URL>/jderest/orchestrator/<orchestration>` and
 * `VITE_AIS_PROXY_PATH/__jderest/<service>` to `<AIS_URL>/jderest/<service>`.
 *
 * @public
 */
export function createAisProxyConfig(
  env: EnvRecord,
  validateEnv?: (env: EnvRecord) => void,
): Record<string, ViteProxyOptions> {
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
      rewrite: (url: string): string => {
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
 * Loads `.env*` files from `envDirs` for `mode` and builds a Vite `server.proxy` config for
 * server-side AIS proxying during local development.
 *
 * @public
 */
export function aisProxy(
  mode: string,
  envDirs: readonly string[],
  validateEnv?: (env: EnvRecord) => void,
): Record<string, ViteProxyOptions> {
  const env = loadDotEnvFiles(mode, envDirs)
  return createAisProxyConfig(env, validateEnv)
}

/**
 * Reads the git build version once per Vite config evaluation. Throws on invalid release tags
 * during `'build'`; logs and falls back to `UNKNOWN_VERSION` during `'serve'`.
 *
 * @public
 */
export function buildVersion(
  command: 'build' | 'serve',
  repoRoot: string,
  label: string = 'jde-classic-page',
): string {
  try {
    return resolveBuildVersion(repoRoot)
  } catch (error: unknown) {
    if (command === 'build') {
      throw error
    }
    console.error(`${label}: no build version. ${String(error)}`)
    return UNKNOWN_VERSION
  }
}

/**
 * Vite plugin that injects `<meta name="<page>-version" content="<version>">` into `<head>` so a
 * deployed EnterpriseOne Classic Page carries its exact build version.
 *
 * @public
 */
export function versionMeta(page: string, version: string): ClassicPageVitePlugin {
  if (!SAFE_PAGE_RE.test(page)) {
    throw new Error(`"${page}" isn't a valid Classic Page name.`)
  }
  if (!SAFE_VERSION_ATTR_RE.test(version)) {
    throw new Error(`"${version}" isn't a version that can go in an HTML attribute.`)
  }
  return {
    name: `jde-classic-page:${page}-version-meta`,
    transformIndexHtml: (): ClassicPageHtmlTagDescriptor[] => [
      { tag: 'meta', attrs: { name: `${page}-version`, content: version }, injectTo: 'head' },
    ],
  }
}

/**
 * Vite build plugin that renames the built HTML entry (default `index.html`) to `home.html` at the
 * root of the output bundle, as required by EnterpriseOne Classic Page uploads.
 *
 * @public
 */
export function classicPageEntry(options?: ClassicPageEntryOptions): ClassicPageVitePlugin {
  const sourceEntry = options?.sourceEntry ?? 'index.html'
  const entryFile = options?.entryFile ?? CLASSIC_PAGE_ENTRY_FILE
  return {
    name: 'jde-classic-page:entry',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      if (sourceEntry === entryFile) {
        return
      }
      const entry = bundle[sourceEntry]
      if (entry?.type !== 'asset' || entry.source === undefined) {
        this.error(`The build produced no ${sourceEntry} to rename.`)
      }
      delete bundle[sourceEntry]
      this.emitFile({ type: 'asset', fileName: entryFile, source: entry.source })
    },
  }
}

/**
 * Convenience Vite plugin bundle combining `classicPageEntry` and optional `versionMeta` stamping.
 *
 * @public
 */
export function classicPagePlugin(options?: ClassicPagePluginOptions): ClassicPageVitePlugin[] {
  const plugins: ClassicPageVitePlugin[] = [classicPageEntry(options)]
  if (options?.version !== undefined) {
    if (options.page === undefined) {
      throw new Error('classicPagePlugin requires options.page when options.version is set.')
    }
    plugins.push(versionMeta(options.page, options.version))
  }
  return plugins
}
