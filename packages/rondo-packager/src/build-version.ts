import {
  STATUS_ARGS,
  TAG_PATTERN,
  UNKNOWN_VERSION,
  describeBuild,
  gitAt,
  gitProblem,
  isBuildVersion,
  isNodeError,
  packageName as jdePackageName,
  releaseAt,
  releaseOf,
  resolveBuildVersion,
  retryWhileHeld,
  savePackage as jdeSavePackage,
  versionIn as jdeVersionIn,
  type Git,
  type Saved,
  type WriteFile,
} from '@tamesystems/jde-classic-page'

// Thin compatibility shim over `@tamesystems/jde-classic-page` preserving Rondo's default `'studio'`
// page name and legacy `savePackage(directory, version, archive, write?, page?)` parameter order.

const DEFAULT_PAGE = 'studio'

export {
  STATUS_ARGS,
  TAG_PATTERN,
  UNKNOWN_VERSION,
  describeBuild,
  gitAt,
  gitProblem,
  isBuildVersion,
  isNodeError,
  releaseAt,
  releaseOf,
  resolveBuildVersion as readBuildVersion,
  retryWhileHeld,
  type Git,
  type Saved,
  type WriteFile,
}

/** The version a built `home.html` carries, which is what names its package. */
export function versionIn(html: string, page = DEFAULT_PAGE): string | undefined {
  return jdeVersionIn(html, page)
}

/** The package's file name for `version` and `page` (default `'studio'`). */
export function packageName(version: string, page = DEFAULT_PAGE): string {
  return jdePackageName(version, page)
}

/**
 * Keeps the package in `directory` using Rondo's legacy parameter order (`write` before `page`,
 * defaulting `page` to `'studio'`).
 */
export function savePackage(
  directory: string,
  version: string,
  archive: Uint8Array,
  write?: WriteFile,
  page = DEFAULT_PAGE,
): Saved {
  return write === undefined
    ? jdeSavePackage(directory, version, archive, page)
    : jdeSavePackage(directory, version, archive, page, write)
}
