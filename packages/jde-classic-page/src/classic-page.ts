import { lstatSync, readdirSync, realpathSync, type Stats } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

// What JD Edwards EnterpriseOne accepts in an "Upload HTML Content" Classic Page zip.

/**
 * Default entry HTML file required at the root of an EnterpriseOne Classic Page zip.
 *
 * @public
 */
export const CLASSIC_PAGE_ENTRY_FILE = 'home.html'

export { CLASSIC_PAGE_TRUST_FILE, injectTrustManifestScriptTag } from './trust-script.ts'

const defaultExtensions = new Set(
  'asp bmp css dat dip gif htm html ico img jfif jpe jpeg jpg js mf pdf png svg tif tiff xml'.split(
    ' ',
  ),
)

/**
 * Oracle's default `E1PageContentExtensionList`. Administrators can customize this list per
 * EnterpriseOne installation.
 *
 * @public
 */
export const DEFAULT_ALLOWED_EXTENSIONS: ReadonlySet<string> = Object.freeze(
  new Set(defaultExtensions),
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
    return defaultExtensions
  }
  const normalized = new Set<string>()
  for (const ext of allowed) {
    normalized.add(ext.replace(/^\./, '').toLowerCase())
  }
  return normalized
}

function hasForbiddenPathStructure(path: string): boolean {
  if (
    (/^[a-z]:/i.test(path) && path.includes('/')) ||
    path === '' ||
    path.startsWith('/') ||
    path.endsWith('/') ||
    path.includes('\\')
  ) {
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
  if (stem && extension === undefined && allowedExtensions.has('noext')) {
    return undefined
  }
  if (!stem || !extension || extra.length > 0) {
    return `${path}: names need exactly one extension`
  }
  if (allowedExtensions.has(extension.toLowerCase())) {
    return undefined
  }
  if (allowedExtensions === defaultExtensions) {
    return `${path}: .${extension} isn't on the default list`
  }
  return `${path}: .${extension} isn't allowed (allowed extensions: ${[...allowedExtensions].join(', ')})`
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
  if (entryFile.includes('/') || !paths.includes(entryFile)) {
    problems.unshift(`${entryFile} must be at the root of the zip`)
  }
  return problems
}

/** Walk only physical descendants, passing the filesystem path separately from the ZIP name. */
export function visitClassicPageFiles(
  distDir: string,
  visit: (name: string, physical: string, stats: Stats) => void,
): string[] {
  const root = realpathSync(distDir)
  const problems: string[] = []
  function walk(directory: string): void {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name)
      const archiveName = relative(root, path).split(sep).join('/')
      const stats = lstatSync(path)
      if (stats.isSymbolicLink()) {
        problems.push(`${archiveName}: symbolic links cannot be packaged`)
        continue
      }
      const physical = realpathSync(path)
      const rel = relative(root, physical)
      if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
        problems.push(`${archiveName}: file is outside the build directory`)
        continue
      }
      if (stats.isDirectory()) {
        walk(physical)
      }
      if (stats.isFile()) {
        visit(archiveName, physical, stats)
      }
    }
  }
  if (lstatSync(distDir).isSymbolicLink()) {
    return ['The build directory cannot be a symbolic link.']
  }
  walk(root)
  return problems
}

export function inventoryProblems(
  files: string[],
  totalBytes: number,
  options?: ClassicPageValidationOptions,
): string[] {
  const problems = [...validateClassicPageFiles(files, options)]
  if (options?.maxTotalBytes !== undefined && totalBytes > options.maxTotalBytes) {
    problems.push(
      `Total uncompressed size (${totalBytes} bytes) exceeds limit of ${options.maxTotalBytes} bytes`,
    )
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
  const files: string[] = []
  let totalBytes = 0
  const problems = visitClassicPageFiles(distDir, (name, _path, stats) => {
    files.push(name)
    totalBytes += stats.size
  })
  files.sort()
  problems.push(...inventoryProblems(files, totalBytes, options))
  return {
    ok: problems.length === 0,
    files,
    totalBytes,
    problems,
  }
}
