import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

import {
  gitProblem,
  packageName,
  savePackage,
  UNKNOWN_VERSION,
  versionIn,
  type Saved,
} from './build-version.ts'
import { findPackageProblems } from './classic-page.ts'
import { createZip } from './zip.ts'

export interface PackageClassicPageOptions {
  readonly page: string
  readonly distDir: string
  readonly releaseDir: string
  readonly repoRoot?: string
}

export interface PackageResult {
  readonly zipPath: string
  readonly version: string
  readonly fileCount: number
  readonly bytes: number
  readonly saved: Saved
}

/**
 * Validates `distDir` against Oracle's Classic Page upload rules, zips it with `home.html` at the
 * root, and saves it into `releaseDir` under the version stamped in `home.html`.
 */
export function packageClassicPage(options: PackageClassicPageOptions): PackageResult {
  const dist = resolve(options.distDir)
  const releases = resolve(options.releaseDir)
  const repoRoot = resolve(options.repoRoot ?? '.')

  const files = readdirSync(dist, { recursive: true, encoding: 'utf8' })
    .filter((path) => statSync(resolve(dist, path)).isFile())
    .map((path) => path.replaceAll('\\', '/'))
    .sort()

  const problems = findPackageProblems(files)
  if (problems.length > 0) {
    throw new Error(`EnterpriseOne would reject this build:\n  ${problems.join('\n  ')}`)
  }

  const version = versionIn(readFileSync(resolve(dist, 'home.html'), 'utf8'), options.page)
  if (version === undefined || version === UNKNOWN_VERSION) {
    const reason = gitProblem(repoRoot) ?? 'Rebuild with `pnpm run package`.'
    throw new Error(
      `This build has no version, so it couldn't be told apart once uploaded. ${reason}`,
    )
  }

  const archive = createZip(
    files.map((path) => ({ path, data: readFileSync(resolve(dist, path)) })),
  )
  const saved = savePackage(releases, version, archive, undefined, options.page)
  const zipPath = join(releases, packageName(version, options.page))
  return { zipPath, version, fileCount: files.length, bytes: archive.length, saved }
}

/** Formats the one-line packaging summary for CLI output. */
export function formatPackageSummary(result: PackageResult, cwd = process.cwd()): string {
  const zip = relative(cwd, result.zipPath)
  const note = result.saved === 'unchanged' ? ', already there and identical' : ''
  return `${zip}: version ${result.version} (${result.fileCount} files, ${result.bytes} bytes${note})\n`
}
