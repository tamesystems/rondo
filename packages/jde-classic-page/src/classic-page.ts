import { readdirSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

// What JD Edwards EnterpriseOne accepts in an "Upload HTML Content" Classic Page zip.

/**
 * Default entry HTML file required at the root of an EnterpriseOne Classic Page zip.
 *
 * @public
 */
export const CLASSIC_PAGE_ENTRY_FILE = 'home.html'

/**
 * Fixed Classic Page zip entry that carries the deployment-time Ed25519 trust manifest.
 *
 * @public
 */
export const CLASSIC_PAGE_TRUST_FILE = 'trust-manifest.js'

const TRUST_SCRIPT_TAG = `<script src="./${CLASSIC_PAGE_TRUST_FILE}"></script>`

/**
 * Injects the `trust-manifest.js` script before the app module (or into `<head>`) so the Player
 * has pinned public keys before boot. Idempotent when the script tag already exists.
 *
 * @public
 */
export function injectTrustManifestScriptTag(html: string): string {
  if (html.includes(CLASSIC_PAGE_TRUST_FILE)) {
    return html
  }
  const moduleScript = /<script\b[^>]*\btype=["']module["'][^>]*>/i.exec(html)
  if (moduleScript?.index !== undefined) {
    return `${html.slice(0, moduleScript.index)}    ${TRUST_SCRIPT_TAG}\n    ${html.slice(moduleScript.index)}`
  }
  const headEnd = /<\/head>/i.exec(html)
  if (headEnd?.index !== undefined) {
    return `${html.slice(0, headEnd.index)}    ${TRUST_SCRIPT_TAG}\n  ${html.slice(headEnd.index)}`
  }
  return `${TRUST_SCRIPT_TAG}\n${html}`
}

/**
 * Oracle's default `E1PageContentExtensionList`. Administrators can customize this list per
 * EnterpriseOne installation.
 *
 * @public
 */
export const DEFAULT_ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set(
  'asp bmp css dat dip gif htm html ico img jfif jpe jpeg jpg js mf pdf png svg tif tiff xml'.split(
    ' ',
  ),
)

/**
 * Options for validating Classic Page file paths or a built directory against Oracle's upload
 * rules.
 *
 * @public
 */
export interface ClassicPageValidationOptions {
  readonly entryFile?: string | undefined
  readonly allowedExtensions?: ReadonlySet<string> | readonly string[] | undefined
  readonly maxTotalBytes?: number | undefined
}

/**
 * Result returned by `validateClassicPageDirectory`.
 *
 * @public
 */
export interface ClassicPageValidationResult {
  readonly ok: boolean
  readonly files: readonly string[]
  readonly totalBytes: number
  readonly problems: readonly string[]
}

function normalizeAllowedExtensions(
  allowed: ReadonlySet<string> | readonly string[] | undefined,
): ReadonlySet<string> {
  if (allowed === undefined) {
    return DEFAULT_ALLOWED_EXTENSIONS
  }
  const normalized = new Set<string>()
  for (const ext of allowed) {
    normalized.add(ext.replace(/^\./, '').toLowerCase())
  }
  return normalized
}

function hasForbiddenPathStructure(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.endsWith('/') || path.includes('\\')) {
    return true
  }
  const segments = path.split('/')
  return segments.some((segment) => segment === '' || segment === '.' || segment === '..')
}

function problemWith(path: string, allowedExtensions: ReadonlySet<string>): string | undefined {
  if (hasForbiddenPathStructure(path)) {
    return `${path}: paths must be relative to the zip root without traversal`
  }
  const name = path.split('/').pop() ?? path
  if (/[;:]/.test(name)) {
    return `${path}: names can't contain a semicolon or colon`
  }
  const [stem, extension, ...extra] = name.split('.')
  if (!stem || !extension || extra.length > 0) {
    return `${path}: names need exactly one extension`
  }
  if (allowedExtensions.has(extension.toLowerCase())) {
    return undefined
  }
  return `${path}: .${extension} isn't on the default list`
}

/**
 * Validates archive-relative file paths against EnterpriseOne's Classic Page upload rules:
 * root entry file (`home.html`), relative path safety, single extension, no semicolons/colons,
 * and allowed extension list.
 *
 * @public
 */
export function validateClassicPageFiles(
  paths: readonly string[],
  options?: ClassicPageValidationOptions,
): readonly string[] {
  const entryFile = options?.entryFile ?? CLASSIC_PAGE_ENTRY_FILE
  const allowedExtensions = normalizeAllowedExtensions(options?.allowedExtensions)
  const problems = paths.flatMap((path) => problemWith(path, allowedExtensions) ?? [])
  if (!paths.includes(entryFile)) {
    problems.unshift(`${entryFile} must be at the root of the zip`)
  }
  return problems
}

/**
 * Scans a built Classic Page directory recursively and validates its relative file paths (and
 * optional `maxTotalBytes` budget) against EnterpriseOne's upload rules.
 *
 * @public
 */
export function validateClassicPageDirectory(
  distDir: string,
  options?: ClassicPageValidationOptions,
): ClassicPageValidationResult {
  const root = resolve(distDir)
  const rawEntries = readdirSync(root, { recursive: true, encoding: 'utf8' })
  const files: string[] = []
  let totalBytes = 0

  for (const entry of rawEntries) {
    const stats = statSync(resolve(root, entry))
    if (!stats.isFile()) {
      continue
    }
    files.push(entry.replaceAll('\\', '/'))
    totalBytes += stats.size
  }

  files.sort()
  const problems = [...validateClassicPageFiles(files, options)]
  if (options?.maxTotalBytes !== undefined && totalBytes > options.maxTotalBytes) {
    problems.push(
      `Total uncompressed size (${totalBytes} bytes) exceeds limit of ${options.maxTotalBytes} bytes`,
    )
  }
  return {
    ok: problems.length === 0,
    files,
    totalBytes,
    problems,
  }
}
