import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Which build this is, from git, in SemVer 2.0 form. A release is a commit tagged `vX.Y.Z`.
// https://semver.org/#spec-item-10
//
// - The tagged commit, unchanged: `1.2.0`.
// - Commits after it: `1.2.0+3.800c695` (three commits on, at 800c695).
// - No release tag yet: `0.0.0+800c695`.
// - Uncommitted changes, including new files: `.dirty` on the end, or `+dirty` on a release.
//
// Build metadata (after `+`) doesn't change a version's precedence, so a dirty or untagged build
// never claims to be a newer release than the tag it came from.

/** Runs git with these arguments and returns its trimmed output, or undefined if git failed. */
export type Git = (args: readonly string[]) => string | undefined

/** What a build with no readable git history is called. Packaging refuses it. */
export const UNKNOWN_VERSION = '0.0.0+unknown'

/** semver.org's own pattern, split so a tag (no build metadata) and a build version share it. */
const NUMBER = '(?:0|[1-9]\\d*)'
const PRERELEASE_PART = '(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)'
const RELEASE = `${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${PRERELEASE_PART}(?:\\.${PRERELEASE_PART})*)?`
const BUILD = '[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*'
const RELEASE_TAG = new RegExp(`^v(${RELEASE})$`)
/** `<tag>-<commits since it>-g<HEAD's hash>`; the tag itself is checked against RELEASE_TAG. */
const DESCRIBED = /^(.+)-(\d+)-g([0-9a-f]+)$/
const BUILD_VERSION = new RegExp(`^${RELEASE}(?:\\+${BUILD})?$`)

/** Every tag that claims to be a release; each one must be valid SemVer. */
export const TAG_PATTERN = 'v[0-9]*'

/** Lists every change, a new file included, whatever personal settings would hide. */
export const STATUS_ARGS = [
  'status',
  '--porcelain=v1',
  '--untracked-files=normal',
  '--ignore-submodules=none',
] as const

/** A whole SemVer version, build metadata allowed. Also keeps a version safe in a file name. */
export function isBuildVersion(text: string): boolean {
  return BUILD_VERSION.test(text)
}

/** The version a release tag names: `v1.2.0` is 1.2.0. Throws on anything else. */
export function releaseOf(tag: string): string {
  const release = RELEASE_TAG.exec(tag)?.[1]
  if (release === undefined) {
    throw new Error(`The tag ${tag} isn't a release tag like v1.2.0 or v1.2.0-rc.1.`)
  }
  return release
}

/**
 * The release a commit is tagged as, if any. A release candidate and its release often share a
 * commit, so a release wins over any candidates; two releases, or two candidates and no release,
 * are ambiguous. Git alone would pick by tag type (an
 * annotated candidate over a plain release), not by version.
 */
export function releaseAt(git: Git, commit: string): string | undefined {
  const tags = (git(['tag', '--no-column', '--points-at', commit, '--list', TAG_PATTERN]) ?? '')
    .split('\n')
    .filter((tag) => tag !== '')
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

/** The nearest release before HEAD, and HEAD's place after it: `3.800c695`, or the commit alone. */
function releaseBefore(git: Git, commit: string): { release: string; position: string } {
  const described = git(['describe', '--tags', '--long', '--abbrev=7', '--match', TAG_PATTERN])
  if (described === undefined) {
    return { release: '0.0.0', position: commit }
  }
  const [, tag, ahead, hash] = DESCRIBED.exec(described) ?? []
  if (tag === undefined || ahead === undefined || hash === undefined) {
    throw new Error(`git describe said ${described}, which isn't a tag, a count, and a commit.`)
  }
  releaseOf(tag)
  // The tagged commit, asked again, so its other tags get the same rule as HEAD's.
  const release = releaseAt(git, `${tag}^{commit}`)
  if (release === undefined) {
    throw new Error(`git describe found ${tag}, but no release tag is on its commit.`)
  }
  return { release, position: `${ahead}.${hash}` }
}

export function describeBuild(git: Git): string {
  const commit = git(['rev-parse', '--short=7', 'HEAD'])
  if (commit === undefined) {
    return UNKNOWN_VERSION
  }
  // Flags spelled out, so personal settings can't hide a change. `--dirty` would miss new files.
  // A status git can't read counts as changed.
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

/** Git in the repository at `cwd`. No shell, so arguments reach git exactly as given. */
export function gitAt(cwd: string): Git {
  return (args) => {
    const run = spawnSync('git', args, { cwd, encoding: 'utf8' })
    return run.status === 0 ? run.stdout.trim() : undefined
  }
}

/** The build's version from the repository at `cwd`. */
export function readBuildVersion(cwd: string): string {
  return describeBuild(gitAt(cwd))
}

/**
 * Why git can't name a build at `cwd`, in git's own words, for when the version came out unknown.
 * The usual causes on Windows: git isn't on this terminal's PATH (installed for Git Bash only, or
 * after the terminal opened), or git distrusts a folder another user created (`safe.directory`).
 */
export function gitProblem(cwd: string): string | undefined {
  const run = spawnSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd, encoding: 'utf8' })
  if (run.error !== undefined) {
    return `git couldn't be started (${run.error.message}). Install Git for Windows with "Git from the command line", then open a new terminal.`
  }
  return run.status === 0 ? undefined : `git said: ${run.stderr.trim()}`
}

const DEFAULT_PAGE = 'studio'
const SAFE_PAGE = /^[a-z][a-z0-9-]*$/

function assertPageName(page: string): string {
  if (!SAFE_PAGE.test(page)) {
    throw new Error(`"${page}" isn't a valid Classic Page name.`)
  }
  return page
}

/** The version a built `home.html` carries, which is what names its package. */
export function versionIn(html: string, page = DEFAULT_PAGE): string | undefined {
  const name = assertPageName(page)
  const version = new RegExp(`<meta name="${name}-version" content="([^"]+)"`).exec(html)?.[1]
  return version !== undefined && isBuildVersion(version) ? version : undefined
}

/**
 * The package's file name. EnterpriseOne allows one extension per uploaded name, and whether that
 * covers the zip's own name is unverified, so the dots become underscores; `home.html` keeps the
 * real version.
 */
export function packageName(version: string, page = DEFAULT_PAGE): string {
  return `${assertPageName(page)}-classic-page-${version.replaceAll('.', '_')}.zip`
}

export type Saved = 'written' | 'unchanged'

/** Writes a whole new file, so a test can make one fail partway. */
export type WriteFile = (path: string, data: Uint8Array) => void

/** Never into an existing file: a leftover partial may still be linked to a delivered zip. */
const writeNewFile: WriteFile = (path, data) => writeFileSync(path, data, { flag: 'wx' })

/** What Windows reports while a scanner, a preview, or a sync client briefly holds a file. */
const HELD_CODES = ['EBUSY', 'EPERM', 'EACCES']
const HELD_RETRY_COUNT = 5
const HELD_RETRY_DELAY_MS = 200

/** Retries an operation another program's brief hold on a file made fail. */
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

/**
 * Keeps the package in `directory`. A release's package is never replaced by different bytes, so the
 * zip that was delivered stays the one on disk; a `dirty` build is a scratch build and may be. The
 * zip is finished under a new temporary name first, so a crash or a full disk can't leave half a
 * zip under the release's name.
 */
export function savePackage(
  directory: string,
  version: string,
  archive: Uint8Array,
  write: WriteFile = writeNewFile,
  page = DEFAULT_PAGE,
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

function publish(
  partial: string,
  path: string,
  version: string,
  archive: Uint8Array,
  page: string,
): Saved {
  const name = packageName(version, page)
  try {
    // A hard link publishes the finished file only if the name is free, on Windows too.
    retryWhileHeld(() => (isScratch(version) ? renameSync(partial, path) : linkSync(partial, path)))
    return 'written'
  } catch (error: unknown) {
    if (!isNodeError(error, 'EEXIST')) {
      throw new Error(`release/${name} couldn't be saved. ${PUBLISH_HINT}`, { cause: error })
    }
  }
  if (Buffer.compare(readFileSync(path), archive) === 0) {
    return 'unchanged'
  }
  throw new Error(
    `release/${name} already holds a different build of ${version}. A delivered package is never replaced; commit the change, or tag a new version.`,
  )
}

const PUBLISH_HINT =
  'Build on a local NTFS drive: FAT32 and exFAT drives, and some network shares, can’t hold the hard link that keeps a release from being replaced. If another program held the file, try again.'

/** Only a warning: by now the zip is saved, or the error that matters is already on its way. */
function removePartial(partial: string): void {
  try {
    retryWhileHeld(() => rmSync(partial, { force: true }))
  } catch (error: unknown) {
    console.error(`e1-packager: the temporary file ${partial} was left behind.`, error)
  }
}

function isScratch(version: string): boolean {
  return version.split('+')[1]?.split('.').includes('dirty') === true
}

export function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}
