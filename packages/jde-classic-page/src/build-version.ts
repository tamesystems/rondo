import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

let cachedGitBin: string | undefined

function resolveGitBin(): string {
  if (cachedGitBin !== undefined) {
    return cachedGitBin
  }
  if (process.platform === 'darwin') {
    // Bypass Apple's /usr/bin/git xcrun trampoline (~3.6x faster spawns on macOS).
    const found = spawnSync('xcrun', ['--find', 'git'], { encoding: 'utf8' })
    const resolved = found.status === 0 ? found.stdout.trim() : ''
    if (resolved !== '' && existsSync(resolved)) {
      cachedGitBin = resolved
      return resolved
    }
  }
  cachedGitBin = 'git'
  return cachedGitBin
}

// SemVer 2.0 build version resolution from git history and atomic release package saving.
//
// - Tagged commit, unchanged: `1.2.0`
// - Commits after a release tag: `1.2.0+3.800c695`
// - No release tag yet: `0.0.0+800c695`
// - Uncommitted changes (including untracked files): `.dirty` or `+dirty`

/**
 * Runs git with the given arguments and returns its trimmed stdout, or `undefined` if git fails.
 *
 * @public
 */
export type Git = (args: readonly string[]) => string | undefined

/**
 * Fallback version string used when git history is unavailable. Packaging refuses this version.
 *
 * @public
 */
export const UNKNOWN_VERSION = '0.0.0+unknown'

const NUMBER = '(?:0|[1-9]\\d*)'
const PRERELEASE_PART = '(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)'
const RELEASE = `${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${PRERELEASE_PART}(?:\\.${PRERELEASE_PART})*)?`
const BUILD = '[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*'
const RELEASE_TAG = new RegExp(`^v(${RELEASE})$`)
const DESCRIBED = /^(.+)-(\d+)-g([0-9a-f]+)$/
const BUILD_VERSION = new RegExp(`^${RELEASE}(?:\\+${BUILD})?$`)
const SAFE_PAGE = /^[a-z][a-z0-9-]*$/

/**
 * Git glob pattern matching release tags (`vX.Y.Z`).
 *
 * @public
 */
export const TAG_PATTERN = 'v[0-9]*'

/**
 * Git status arguments that always report untracked files and submodule changes regardless of user
 * git config.
 *
 * @public
 */
export const STATUS_ARGS: readonly [
  'status',
  '--porcelain=v1',
  '--untracked-files=normal',
  '--ignore-submodules=none',
] = ['status', '--porcelain=v1', '--untracked-files=normal', '--ignore-submodules=none']

/**
 * Outcome returned by `savePackage`: `'written'` when a new file was written, or `'unchanged'`
 * when the release file already existed with identical bytes.
 *
 * @public
 */
export type Saved = 'written' | 'unchanged'

/**
 * File writer hook accepted by `savePackage` (for testing partial-write failures).
 *
 * @public
 */
export type WriteFile = (path: string, data: Uint8Array) => void

/**
 * Returns `true` when `text` is a valid SemVer 2.0 build version string (safe for filenames and
 * HTML meta attributes).
 *
 * @public
 */
export function isBuildVersion(text: string): boolean {
  return BUILD_VERSION.test(text)
}

/**
 * Extracts the SemVer release version from a git tag (for example, `v1.2.0` becomes `'1.2.0'`).
 * Throws on invalid release tags.
 *
 * @public
 */
export function releaseOf(tag: string): string {
  const release = RELEASE_TAG.exec(tag)?.[1]
  if (release === undefined) {
    throw new Error(`The tag ${tag} isn't a release tag like v1.2.0 or v1.2.0-rc.1.`)
  }
  return release
}

/**
 * Resolves the release version pointing at `commit`, preferring a final release over a prerelease
 * candidate on the same commit and throwing on ambiguous tags.
 *
 * @public
 */
export function releaseAt(git: Git, commit: string): string | undefined {
  const output = git(['tag', '--no-column', '--points-at', commit, '--list', TAG_PATTERN])
  if (output === undefined) {
    throw new Error(`git tag could not list release tags on ${commit}.`)
  }
  const tags = output.split('\n').filter((tag) => tag !== '')
  const releases = tags.map(releaseOf)
  const final = releases.filter((release) => !release.includes('-'))
  const candidates = final.length > 0 ? final : releases
  if (candidates.length > 1) {
    throw new Error(
      `This commit has more than one release tag (${tags.join(', ')}). Remove all but one.`,
    )
  }
  return candidates[0]
}

function releaseBefore(git: Git, commit: string): { release: string; position: string } {
  const described = git([
    'describe',
    '--always',
    '--tags',
    '--long',
    '--abbrev=7',
    '--match',
    TAG_PATTERN,
  ])
  if (described === undefined) {
    throw new Error('git describe could not read the release history.')
  }
  if (described === commit) {
    return { release: '0.0.0', position: commit }
  }
  const [, tag, ahead, hash] = DESCRIBED.exec(described) ?? []
  if (tag === undefined || ahead === undefined || hash === undefined) {
    throw new Error(`git describe said ${described}, which isn't a tag, a count, and a commit.`)
  }
  releaseOf(tag)
  const release = releaseAt(git, `${tag}^{commit}`)
  if (release === undefined) {
    throw new Error(`git describe found ${tag}, but no release tag is on its commit.`)
  }
  return { release, position: `${ahead}.${hash}` }
}

/**
 * Computes a SemVer 2.0 build version from a `Git` runner, returning `UNKNOWN_VERSION` when not in
 * a readable git repository.
 *
 * @public
 */
export function describeBuild(git: Git): string {
  const commit = git(['rev-parse', '--short=7', 'HEAD'])
  if (commit === undefined) {
    return UNKNOWN_VERSION
  }
  const status = git(STATUS_ARGS)
  const metadata: string[] = []
  let release = releaseAt(git, 'HEAD')
  if (release === undefined) {
    const before = releaseBefore(git, commit)
    release = before.release
    metadata.push(before.position)
  }
  if (status !== '') {
    metadata.push('dirty')
  }
  return metadata.length === 0 ? release : `${release}+${metadata.join('.')}`
}

/**
 * Creates a `Git` runner bound to `cwd` without invoking a shell.
 *
 * @public
 */
export function gitAt(cwd: string): Git {
  const gitBin = resolveGitBin()
  return (args) => {
    const run = spawnSync(gitBin, args, { cwd, encoding: 'utf8' })
    return run.status === 0 ? run.stdout.trim() : undefined
  }
}

/**
 * Resolves the SemVer 2.0 build version from the git repository at `cwd`.
 *
 * @public
 */
export function resolveBuildVersion(cwd: string): string {
  return describeBuild(gitAt(cwd))
}

/**
 * Explains why git could not resolve a build version at `cwd`, or returns `undefined` if git
 * succeeded.
 *
 * @public
 */
export function gitProblem(cwd: string): string | undefined {
  const run = spawnSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd, encoding: 'utf8' })
  if (run.error !== undefined) {
    return `git couldn't be started (${run.error.message}). Ensure git is on your PATH, then open a new terminal.`
  }
  return run.status === 0 ? undefined : `git said: ${run.stderr.trim()}`
}

function assertPageName(page: string): string {
  if (!SAFE_PAGE.test(page)) {
    throw new Error(`"${page}" isn't a valid Classic Page name.`)
  }
  return page
}

function htmlAttributes(text: string): Map<string, string> {
  const attrs = new Map<string, string>()
  const attribute =
    /([^\t\n\f\r /=>]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r >]+)))?/g
  for (const [, key, double, single, bare] of text.matchAll(attribute)) {
    const lower = key?.toLowerCase()
    if (lower !== undefined && !attrs.has(lower)) {
      attrs.set(lower, double ?? single ?? bare ?? '')
    }
  }
  return attrs
}

// Consume complete tags so quoted attributes, comments and text-only elements cannot
// supply a version stamp. Built pages can use quoted or unquoted HTML attributes.
function metaContent(html: string, name: string): string | undefined {
  const tags = /<!--[\s\S]*?(?:-->|$)|<([a-z][^\t\n\f\r />]*)((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi
  for (let tag = tags.exec(html); tag !== null; tag = tags.exec(html)) {
    const element = tag[1]?.toLowerCase()
    if (element === 'meta') {
      const attrs = htmlAttributes(tag[2] ?? '')
      if (attrs.get('name') === name) {
        return attrs.get('content')
      }
    } else if (
      element &&
      /^(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript)$/.test(element)
    ) {
      const end = new RegExp(`</${element}(?:[\\t\\n\\f\\r /][^>]*)?>`, 'ig')
      end.lastIndex = tags.lastIndex
      if (!end.exec(html)) {
        return undefined
      }
      tags.lastIndex = end.lastIndex
    }
  }
  return undefined
}

/**
 * Reads the stamped build version from `<meta name="<page>-version" content="...">` inside built
 * HTML.
 *
 * @public
 */
export function versionIn(html: string, page: string): string | undefined {
  const name = `${assertPageName(page)}-version`
  const version = metaContent(html, name)
  return version !== undefined && isBuildVersion(version) ? version : undefined
}

/**
 * Builds the Classic Page zip filename with dots replaced by underscores so the zip filename
 * itself has only a single `.zip` extension.
 *
 * @public
 */
export function packageName(version: string, page: string): string {
  if (!isBuildVersion(version) || version === UNKNOWN_VERSION) {
    throw new Error(`"${version}" isn't a packageable build version.`)
  }
  return `${assertPageName(page)}-classic-page-${version.replaceAll('.', '_')}.zip`
}

const writeNewFile: WriteFile = (path, data) => writeFileSync(path, data, { flag: 'wx' })

const HELD_CODES = ['EBUSY', 'EPERM', 'EACCES']
const HELD_RETRY_COUNT = 5
const HELD_RETRY_DELAY_MS = 200

/**
 * Returns `true` when `error` is a Node.js `Error` carrying the specified `code`.
 *
 * @public
 */
export function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

/**
 * Retries a filesystem operation briefly when Windows or another process temporarily locks a file.
 *
 * @public
 */
export function retryWhileHeld(operation: () => void): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      operation()
      return
    } catch (error: unknown) {
      if (attempt >= HELD_RETRY_COUNT || !HELD_CODES.some((code) => isNodeError(error, code))) {
        throw error
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, HELD_RETRY_DELAY_MS)
    }
  }
}

const PUBLISH_HINT =
  'Build on a local NTFS drive: FAT32 and exFAT drives, and some network shares, cannot hold the hard link that keeps a release from being replaced. If another program held the file, try again.'

function isScratch(version: string): boolean {
  return version.split('+')[1]?.split('.').includes('dirty') === true
}

function removePartial(partial: string): void {
  try {
    retryWhileHeld(() => rmSync(partial, { force: true }))
  } catch (error: unknown) {
    console.error(`jde-classic-page: the temporary file ${partial} was left behind.`, error)
  }
}

function publish(
  partial: string,
  path: string,
  version: string,
  archive: Uint8Array,
  page: string,
): Saved {
  const name = packageName(version, page)
  try {
    retryWhileHeld(() => (isScratch(version) ? renameSync(partial, path) : linkSync(partial, path)))
    return 'written'
  } catch (error: unknown) {
    if (!isNodeError(error, 'EEXIST')) {
      throw new Error(`${name} couldn't be saved. ${PUBLISH_HINT}`, { cause: error })
    }
  }
  if (Buffer.compare(readFileSync(path), archive) === 0) {
    return 'unchanged'
  }
  throw new Error(
    `${name} already holds a different build of ${version}. A delivered package is never replaced; commit the change, or tag a new version.`,
  )
}

/**
 * Atomically writes a packaged zip into `directory`. Clean releases are immutable (identical bytes
 * return `'unchanged'`; different bytes throw), while `+dirty` scratch builds may be overwritten.
 *
 * @public
 */
export function savePackage(
  directory: string,
  version: string,
  archive: Uint8Array,
  page: string,
  write: WriteFile = writeNewFile,
): Saved {
  const name = packageName(version, page)
  const path = join(directory, name)
  const partial = join(directory, `.${name}.${randomUUID()}.partial`)
  mkdirSync(directory, { recursive: true })
  try {
    write(partial, archive)
    return publish(partial, path, version, archive, page)
  } finally {
    removePartial(partial)
  }
}
