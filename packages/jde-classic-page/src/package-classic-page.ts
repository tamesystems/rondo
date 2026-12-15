import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'

import {
  gitProblem,
  isBuildVersion,
  packageName,
  savePackage,
  UNKNOWN_VERSION,
  versionIn,
  type Saved,
} from './build-version.ts'
import {
  CLASSIC_PAGE_ENTRY_FILE,
  CLASSIC_PAGE_TRUST_FILE,
  injectTrustManifestScriptTag,
  validateClassicPageDirectory,
} from './classic-page.ts'
import { writeZip } from './zip.ts'

/**
 * Options for `packageClassicPage`.
 *
 * @public
 */
export interface PackageClassicPageOptions {
  readonly page: string
  readonly distDir: string
  readonly releaseDir: string
  readonly repoRoot?: string | undefined
  readonly version?: string | undefined
  readonly entryFile?: string | undefined
  readonly allowedExtensions?: ReadonlySet<string> | readonly string[] | undefined
  readonly maxTotalBytes?: number | undefined
  /** Pre-rendered `trust-manifest.js` script embedded in the package (validated by its caller). */
  readonly trustManifestScript?: string | undefined
}

/**
 * Summary returned by `packageClassicPage`.
 *
 * @public
 */
export interface PackageClassicPageResult {
  readonly zipPath: string
  readonly version: string
  readonly fileCount: number
  readonly bytes: number
  readonly saved: Saved
}

/**
 * Options for `checkProductionConfig`, which builds an app with dev-only sentinel values and
 * verifies none leak into production output files.
 *
 * @public
 */
export interface ProductionConfigCheckOptions {
  readonly appDir: string
  readonly buildCommand?: readonly string[] | undefined
  readonly vpBin?: string | undefined
  readonly sentinels: readonly string[]
  readonly env: Readonly<Record<string, string | undefined>>
}

function resolvePackageVersion(
  options: PackageClassicPageOptions,
  dist: string,
  entryFile: string,
  repoRoot: string,
): string {
  if (options.version !== undefined) {
    if (!isBuildVersion(options.version) || options.version === UNKNOWN_VERSION) {
      throw new Error(`Invalid package version "${options.version}".`)
    }
    return options.version
  }
  const html = readFileSync(resolve(dist, entryFile), 'utf8')
  const version = versionIn(html, options.page)
  if (version === undefined || version === UNKNOWN_VERSION) {
    const reason = gitProblem(repoRoot) ?? 'Stamp a build version or pass options.version.'
    throw new Error(
      `This build has no version, so it couldn't be told apart once uploaded. ${reason}`,
    )
  }
  return version
}

function buildPackageEntries(
  options: PackageClassicPageOptions,
  dist: string,
  entryFile: string,
  files: readonly string[],
): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>()
  for (const path of files) {
    entries.set(path, new Uint8Array(readFileSync(resolve(dist, path))))
  }
  if (options.trustManifestScript === undefined) {
    return entries
  }
  if (options.trustManifestScript.trim() === '') {
    throw new Error('Trust manifest script cannot be empty.')
  }
  const encoder = new TextEncoder()
  entries.set(CLASSIC_PAGE_TRUST_FILE, encoder.encode(options.trustManifestScript))
  const html = new TextDecoder().decode(entries.get(entryFile) ?? new Uint8Array())
  entries.set(entryFile, encoder.encode(injectTrustManifestScriptTag(html)))
  return entries
}

/**
 * Validates `distDir` against Oracle's Classic Page upload rules, creates a deterministic zip with
 * `home.html` at the root, and atomically saves it into `releaseDir`.
 *
 * @public
 */
export function packageClassicPage(options: PackageClassicPageOptions): PackageClassicPageResult {
  const dist = resolve(options.distDir)
  const releases = resolve(options.releaseDir)
  const repoRoot = resolve(options.repoRoot ?? '.')
  const entryFile = options.entryFile ?? CLASSIC_PAGE_ENTRY_FILE

  const validation = validateClassicPageDirectory(dist, {
    entryFile,
    allowedExtensions: options.allowedExtensions,
    maxTotalBytes: options.maxTotalBytes,
  })
  if (!validation.ok) {
    throw new Error(`EnterpriseOne would reject this build:\n  ${validation.problems.join('\n  ')}`)
  }

  const version = resolvePackageVersion(options, dist, entryFile, repoRoot)
  const entries = buildPackageEntries(options, dist, entryFile, validation.files)
  const orderedPaths = [...entries.keys()].sort()
  const archive = writeZip(
    orderedPaths.map((path) => ({ path, data: entries.get(path) ?? new Uint8Array() })),
  )
  const saved = savePackage(releases, version, archive, options.page)
  const zipPath = join(releases, packageName(version, options.page))
  return {
    zipPath,
    version,
    fileCount: entries.size,
    bytes: archive.byteLength,
    saved,
  }
}

/**
 * Formats a concise one-line summary for CLI packaging output.
 *
 * @public
 */
export function formatPackageSummary(
  result: PackageClassicPageResult,
  cwd: string = process.cwd(),
): string {
  const zip = relative(cwd, result.zipPath)
  const note = result.saved === 'unchanged' ? ', already there and identical' : ''
  return `${zip}: version ${result.version} (${result.fileCount} files, ${result.bytes} bytes${note})\n`
}

function resolveBuildInvocation(
  options: ProductionConfigCheckOptions,
  outputDir: string,
): { readonly command: string; readonly args: readonly string[] } {
  if (options.buildCommand !== undefined && options.buildCommand.length > 0) {
    const [command, ...rest] = options.buildCommand
    if (command === undefined) {
      throw new Error('checkProductionConfig requires a non-empty buildCommand or vpBin.')
    }
    return { command, args: [...rest, '--outDir', outputDir] }
  }
  if (options.vpBin !== undefined && options.vpBin !== '') {
    return { command: process.execPath, args: [options.vpBin, 'build', '--outDir', outputDir] }
  }
  throw new Error('checkProductionConfig requires either buildCommand or vpBin.')
}

/**
 * Builds `appDir` into a temporary directory with identifiable dev settings in `env` and proves
 * none of `sentinels` reach any emitted production asset.
 *
 * @public
 */
export function checkProductionConfig(options: ProductionConfigCheckOptions): void {
  const output = mkdtempSync(join(tmpdir(), 'jde-classic-page-config-'))
  try {
    const { command, args } = resolveBuildInvocation(options, output)
    const run = spawnSync(command, [...args], {
      cwd: options.appDir,
      env: { ...process.env, ...options.env },
      encoding: 'utf8',
    })
    if (run.error !== undefined) {
      throw new Error(`The production config check could not start build: ${run.error.message}`, {
        cause: run.error,
      })
    }
    if (run.status !== 0) {
      throw new Error(`The production config check could not build: ${run.stderr}`)
    }
    for (const entry of readdirSync(output, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) {
        continue
      }
      const source = readFileSync(join(entry.parentPath, entry.name), 'utf8')
      if (options.sentinels.some((value) => source.includes(value))) {
        throw new Error('Development settings reached a production asset.')
      }
    }
  } finally {
    rmSync(output, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  }
}
