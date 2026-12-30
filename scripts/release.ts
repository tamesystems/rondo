import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'
import { parseEnv } from 'node:util'

import {
  gitAt,
  isNodeError,
  packageName,
  releaseAt,
  releaseOf,
  STATUS_ARGS,
  TAG_PATTERN,
  versionIn,
  type Git,
} from '../packages/rondo-packager/src/index.ts'
import { createInvocationReceiptPath, getReleaseSteps, type CheckStep } from './check-registry.ts'
import {
  admitReleaseByDigest,
  buildQualificationStatement,
  parseGuaranteeEvidenceEntries,
  signQualificationStatement,
  type QualificationGateReceipt,
  type SignedQualificationEnvelope,
} from './release-admission.ts'

// `pnpm release` shows where things stand. `pnpm release patch|minor|major [--rc] [--dry-run]`
// checks, tags, packages, and copies one release, or changes nothing. `pnpm release finish`
// completes one that was interrupted after its tag. See the README's Releasing section.

export type Bump = 'patch' | 'minor' | 'major'

export interface Request {
  readonly action: 'status' | 'release' | 'finish'
  readonly bump?: Bump
  readonly candidate: boolean
  readonly dryRun: boolean
  /** Release without a backed-up copy, for a machine with no share. */
  readonly noCopy: boolean
}

const RELEASE_BRANCH = 'main'
export const COPY_SETTING = 'E1_PAGES_RELEASE_COPY_DIR'
/** Files built elsewhere that this release also delivers, such as an EAS `.apk` or package `.tgz`. */
const ARTIFACTS_SETTING = 'E1_RELEASE_ARTIFACTS'
const BUMPS: readonly Bump[] = ['patch', 'minor', 'major']
const USAGE = `Usage: pnpm release [patch|minor|major] [--rc] [--dry-run] [--no-copy]
       pnpm release finish [--no-copy]

  patch      1.2.0 -> 1.2.1, for fixes
  minor      1.2.0 -> 1.3.0, for new behavior
  major      1.2.0 -> 2.0.0, for changes people must prepare for
  --rc       a release candidate of that version: 1.3.0-rc.1, then rc.2; the plain bump releases it
  --dry-run  run the checks and show the release; nothing is tagged, built, packaged, or copied
  --no-copy  release without the backed-up copy that ${COPY_SETTING} names
  finish     complete a release that stopped after its tag: build, package, and copy it

Set ${ARTIFACTS_SETTING} to the comma-separated paths of other files this release delivers (.apk, .aab, .tgz, .modl, .zip). The release stops if one is missing.

With no arguments, shows where things stand and what each choice would make.`

/** `1 commit`, `3 commits`. */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

export function parseRequest(args: readonly string[]): Request | string {
  const flags = new Set(args.filter((arg) => arg.startsWith('--')))
  const words = args.filter((arg) => !arg.startsWith('--'))
  const unknown = [...flags].find((flag) => !['--rc', '--dry-run', '--no-copy'].includes(flag))
  const [word, extra] = words
  if (unknown !== undefined || extra !== undefined) {
    return `Don't know "${unknown ?? extra}".\n\n${USAGE}`
  }
  const options = {
    candidate: flags.has('--rc'),
    dryRun: flags.has('--dry-run'),
    noCopy: flags.has('--no-copy'),
  }
  if (word === undefined) {
    return flags.size === 0
      ? { action: 'status', ...options }
      : `Say which part to bump: patch, minor, or major.\n\n${USAGE}`
  }
  if (word === 'finish') {
    return options.candidate || options.dryRun
      ? `finish takes only --no-copy.\n\n${USAGE}`
      : { action: 'finish', ...options }
  }
  const bump = BUMPS.find((each) => each === word)
  return bump === undefined
    ? `Don't know "${word}".\n\n${USAGE}`
    : { action: 'release', bump, ...options }
}

type Core = readonly [number, number, number]

function coreOf(version: string): Core {
  const [major = 0, minor = 0, patch = 0] = (version.split('-')[0] ?? '').split('.').map(Number)
  return [major, minor, patch]
}

function compareCores(a: Core, b: Core): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

/** The newest final release among `versions` (prereleases skipped), or 0.0.0 before the first. */
export function latestFinal(versions: readonly string[]): string {
  const finals = versions.filter((version) => !version.includes('-'))
  return finals.toSorted((a, b) => compareCores(coreOf(b), coreOf(a)))[0] ?? '0.0.0'
}

function bumped([major, minor, patch]: Core, bump: Bump): string {
  switch (bump) {
    case 'major':
      return `${major + 1}.0.0`
    case 'minor':
      return `${major}.${minor + 1}.0`
    case 'patch':
      return `${major}.${minor}.${patch + 1}`
  }
}

/**
 * The version a bump makes from the releases there are. A candidate counts up from the highest
 * `-rc.N` of its version; the plain bump of a version with candidates releases it.
 */
export function nextVersion(versions: readonly string[], bump: Bump, candidate: boolean): string {
  const target = bumped(coreOf(latestFinal(versions)), bump)
  if (versions.includes(target)) {
    throw new Error(`${target} is already released.`)
  }
  if (!candidate) {
    return target
  }
  const numbers = versions.flatMap((version) => {
    const match = new RegExp(`^${target.replaceAll('.', '\\.')}-rc\\.(\\d+)$`).exec(version)
    return match === null ? [] : [Number(match[1])]
  })
  return `${target}-rc.${Math.max(0, ...numbers) + 1}`
}

/**
 * Why HEAD can't take `version`, if it can't. A commit is released once, except that a candidate's
 * commit may become the release it was a candidate for.
 */
export function alreadyReleased(atHead: string | undefined, version: string): string | undefined {
  if (atHead === undefined) {
    return undefined
  }
  const promotes =
    atHead.includes('-') &&
    !version.includes('-') &&
    compareCores(coreOf(atHead), coreOf(version)) === 0
  return promotes
    ? undefined
    : `This commit is already released as ${atHead}. If its zip is missing, run: pnpm release finish`
}

/** Ignition's module.xml requires numeric `major.minor.patch` (stripping `-rc.N` suffixes). */
export function ignitionModlVersion(version: string): string {
  return version.split('-')[0] || '0.1.0'
}

/** Output filename produced by `packages/rondo-ignition-module` for a stamped release version. */
export function ignitionModlFilename(version: string, signed: boolean): string {
  return signed ? `E1Stacks-${version}.modl` : `E1Stacks-${version}.unsigned.modl`
}

function runIgnitionWebBuildForModl(root: string, env: NodeJS.ProcessEnv): string | undefined {
  const webBuild = spawnSync('pnpm', ['run', 'ignition:web:build'], {
    cwd: root,
    env,
    encoding: 'utf8',
  })
  if (webBuild.error !== undefined || webBuild.status !== 0) {
    return (
      webBuild.error?.message ??
      (webBuild.stderr.trim() || `pnpm run ignition:web:build exited with ${webBuild.status}`)
    )
  }
  return undefined
}

/** Stamps and builds `E1Stacks-<version>.modl` via Gradle when Ignition release artifacts are requested. */
export function stampIgnitionModl(
  root: string,
  version: string,
  env: NodeJS.ProcessEnv = process.env,
): { readonly ok: boolean; readonly outputPath?: string | undefined; readonly message: string } {
  const modlDir = join(root, 'packages', 'rondo-ignition-module')
  if (!existsSync(join(modlDir, 'build.gradle.kts'))) {
    return { ok: false, message: 'packages/rondo-ignition-module is not present in this checkout.' }
  }
  const webErr = runIgnitionWebBuildForModl(root, env)
  if (webErr !== undefined) {
    return { ok: false, message: webErr }
  }
  const run = spawnSync(
    'gradle',
    [
      '-p',
      modlDir,
      'clean',
      'build',
      'verifyWebBundleHash',
      `-Pproject_version=${version}`,
      '--no-daemon',
    ],
    {
      cwd: root,
      env: { ...env, E1_MODL_VERSION: version },
      encoding: 'utf8',
    },
  )
  if (run.error !== undefined || run.status !== 0) {
    return {
      ok: false,
      message: run.error?.message ?? (run.stderr.trim() || `gradle exited with ${run.status}`),
    }
  }
  const signedPath = join(modlDir, 'build', ignitionModlFilename(version, true))
  const unsignedPath = join(modlDir, 'build', ignitionModlFilename(version, false))
  const builtPath = existsSync(signedPath) ? signedPath : unsignedPath
  if (!existsSync(builtPath)) {
    return { ok: false, message: `Expected .modl not found under ${join(modlDir, 'build')}` }
  }
  const destDir = join(root, 'release')
  mkdirSync(destDir, { recursive: true })
  const destPath = join(destDir, basename(builtPath))
  copyFileSync(builtPath, destPath)
  writeChecksum(destPath)
  return { ok: true, outputPath: destPath, message: `Stamped ${basename(destPath)}` }
}

/** The tag's message: the version, then each commit since the last release, oldest first. */
export function releaseNotes(version: string, subjects: readonly string[]): string {
  const lines =
    subjects.length === 0
      ? ['- No changes since the last release.']
      : subjects.map((subject) => `- ${subject}`)
  return `E1 Pages ${version}\n\n${lines.join('\n')}\n`
}

/** A git command whose failure must stop the release, with git's own words. */
export type MustGit = (args: readonly string[]) => string

let cachedGitBin: string | undefined

function resolveGitBin(): string {
  if (cachedGitBin !== undefined) {
    return cachedGitBin
  }
  if (process.platform === 'darwin') {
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

export function mustGitAt(cwd: string): MustGit {
  const gitBin = resolveGitBin()
  return (args) => {
    const run = spawnSync(gitBin, args, { cwd, encoding: 'utf8' })
    if (run.error !== undefined) {
      throw new Error(
        `git couldn't be started (${run.error.message}). Install Git for Windows with "Git from the command line", then open a new terminal.`,
      )
    }
    if (run.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${run.stderr.trim() || `exit ${run.status}`}`)
    }
    return run.stdout.trim()
  }
}

export type Step = CheckStep

/** What a release does to the outside world, so tests can run one without a real build. */
export interface Tools {
  readonly root: string
  /** For questions whose failure is an answer, such as "is HEAD on a branch?". */
  readonly git: Git
  /** For everything else. */
  readonly must: MustGit
  /** Runs a check, build, or package step; false if it failed, with its output already shown. */
  readonly run: (step: Step) => boolean
  readonly write: (text: string) => void
  /** The environment, for the copy setting. */
  readonly env: Readonly<Record<string, string | undefined>>
}

/** Every check from the unified check registry, then build, smoke, and package (all through Node). */
export function steps(root: string): { checks: Step[]; build: Step[] } {
  const resolved = getReleaseSteps(root)
  return {
    checks: [...resolved.checks],
    build: [...resolved.build],
  }
}

/** Where to keep a copy of each release, if set, from the environment or `.env.local`. */
export function copyDirectory(tools: Tools): string | undefined {
  const local = join(tools.root, '.env.local')
  const text = existsSync(local) ? readFileSync(local, 'utf8') : ''
  // Unquoted, `#` starts a comment, which would quietly shorten a path such as `C:\A#B`.
  if (new RegExp(`^\\s*(?:export\\s+)?${COPY_SETTING}\\s*=\\s*[^'"\\s][^\\n]*#`, 'm').test(text)) {
    throw new Error(
      `${COPY_SETTING} in .env.local has a # that would cut the path short. Put the path in single quotes: ${COPY_SETTING}='C:\\Releases#1'`,
    )
  }
  const directory = (tools.env[COPY_SETTING] ?? parseEnv(text)[COPY_SETTING])?.trim()
  return directory === '' ? undefined : directory
}

function reachable(directory: string): boolean {
  return existsSync(directory) && statSync(directory).isDirectory()
}

/** The copy folder, checked before anything changes; undefined when the release goes uncopied. */
function copyTarget(tools: Tools, request: Request): string | undefined {
  if (request.noCopy) {
    return undefined
  }
  const directory = copyDirectory(tools)
  if (directory === undefined) {
    throw new Error(
      `${COPY_SETTING} isn't set, so this release would have no backed-up copy. Set it in .env.local, or release with --no-copy.`,
    )
  }
  if (!reachable(directory)) {
    throw new Error(
      `${directory} isn't a folder this machine can reach. Connect the share, or check ${COPY_SETTING}. A mapped drive can be missing in an administrator terminal; a \\\\server\\share path isn't.`,
    )
  }
  return directory
}

/** Everything about the repository a release depends on, read before anything changes. */
interface Repository {
  readonly commit: string
  readonly versions: string[]
  readonly latest: string
  readonly atHead: string | undefined
  readonly subjects: string[]
  readonly problems: string[]
}

/** On main with nothing uncommitted: what must still hold when the tag is made. */
function placeProblems(tools: Tools): string[] {
  const problems: string[] = []
  const branch = tools.git(['symbolic-ref', '--quiet', '--short', 'HEAD'])
  if (branch !== RELEASE_BRANCH) {
    problems.push(
      `Releases come from ${RELEASE_BRANCH}, and this is ${branch ?? 'a detached HEAD'}. Switch with: git switch ${RELEASE_BRANCH}`,
    )
  }
  const status = tools.must(STATUS_ARGS)
  if (status !== '') {
    problems.push(
      `There are uncommitted changes or new files, so the release wouldn't match any commit:\n${status}`,
    )
  }
  return problems
}

function headCommit(tools: Tools): string {
  return tools.must(['rev-parse', '--verify', 'HEAD^{commit}'])
}

/** `releaseAt` and friends through the strict runner: a failed lookup must not read as "no tag". */
function strict(tools: Tools): Git {
  return (args) => tools.must(args)
}

/** `merge-base --is-ancestor` exits 1 for "no"; any other failure is git failing, not an answer. */
function isAncestor(tools: Tools, ancestor: string, commit: string): boolean {
  const run = spawnSync('git', ['merge-base', '--is-ancestor', ancestor, commit], {
    cwd: tools.root,
    encoding: 'utf8',
  })
  if (run.status === 0 || run.status === 1) {
    return run.status === 0
  }
  throw new Error(
    `git merge-base --is-ancestor failed: ${run.stderr.trim() || run.error?.message || `exit ${run.status}`}`,
  )
}

function readRepository(tools: Tools): Repository {
  const commit = headCommit(tools)
  const tags = tools.must(['tag', '--no-column', '--list', TAG_PATTERN]).split('\n').filter(Boolean)
  const versions = tags.map(releaseOf)
  const latest = latestFinal(versions)
  const problems = placeProblems(tools)
  const released = versions.includes(latest)
  // Every tag reserves its version, but only a release this commit came from can be its base.
  if (released && !isAncestor(tools, `v${latest}`, commit)) {
    problems.push(
      `The newest release, v${latest}, isn't in this branch's history, so a release from here wouldn't contain it. Merge it into ${RELEASE_BRANCH} first.`,
    )
  }
  const range = released ? `v${latest}..${commit}` : commit
  const log = tools.must(['log', '--no-merges', '--reverse', '--format=%s', range])
  const atHead = releaseAt(strict(tools), commit)
  return { commit, versions, latest, atHead, subjects: log.split('\n').filter(Boolean), problems }
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/**
 * Puts `source` in `directory` under its own name, never over another file: the copy fails at once
 * if the name is taken, on a share too. Nothing in `directory` is ever deleted; a copy that went
 * wrong is reported for a person to look at.
 */
export function placeCopy(source: string, directory: string): 'copied' | 'already there' {
  const target = join(directory, basename(source))
  try {
    copyFileSync(source, target, constants.COPYFILE_EXCL)
  } catch (error: unknown) {
    if (!isNodeError(error, 'EEXIST')) {
      throw error
    }
    if (sha256(target) === sha256(source)) {
      return 'already there'
    }
    throw new Error(
      `${target} already exists and differs from this release. If an earlier copy was interrupted, it's incomplete: remove it and run: pnpm release finish. Otherwise check which is right first; a delivered package is never replaced.`,
      { cause: error },
    )
  }
  if (sha256(target) !== sha256(source)) {
    throw new Error(
      `The copy at ${target} doesn't match the zip. Check it, remove it if it's the bad copy, and run: pnpm release finish`,
    )
  }
  return 'copied'
}

/**
 * The `<sha256>  <name>` file beside the zip, the format `sha256sum -c` reads. Written once: an
 * existing one that disagrees means the zip changed after its release, which stops the copy.
 */
function writeChecksum(zip: string): void {
  const path = `${zip}.sha256`
  const line = `${sha256(zip)}  ${basename(zip)}\n`
  if (!existsSync(path)) {
    writeFileSync(path, line, { flag: 'wx' })
    return
  }
  if (readFileSync(path, 'utf8') !== line) {
    throw new Error(
      `${basename(zip)} doesn't match ${basename(path)}, so the zip may have changed since it was released. Find the delivered copy before going further; if you're sure the zip is right, delete ${basename(path)} and run: pnpm release finish`,
    )
  }
}

/**
 * Builds and packages `commit`, which HEAD must be; returns the zip. A zip already in release/ under
 * this version is kept only if the new one matches it byte for byte. The tree is checked again
 * between the build and the package, so an edit made while it built can't ship under the version.
 */
function withReceiptArg(step: Step, receiptPath: string): Step {
  return { ...step, args: [...step.args, `--receipt=${receiptPath}`] }
}

function stampOptionalIgnitionRelease(tools: Tools, version: string): string | undefined {
  if (tools.env.E1_RELEASE_WITH_IGNITION !== '1') {
    return undefined
  }
  const modl = stampIgnitionModl(tools.root, version, tools.env)
  if (!modl.ok || modl.outputPath === undefined) {
    throw new Error(`Ignition .modl release stamping failed: ${modl.message}`)
  }
  tools.write(`${modl.message}\n`)
  return modl.outputPath
}

function assertBuiltVersionMatches(root: string, version: string): void {
  const built = versionIn(
    readFileSync(join(root, 'apps', 'studio', 'dist', 'home.html'), 'utf8'),
    'studio',
  )
  if (built !== version) {
    throw new Error(`The build came out as ${built ?? 'no version'}, not ${version}.`)
  }
}

function resolveBuildTuple(root: string): readonly [Step, Step, Step] {
  const [build, smoke, pack] = steps(root).build
  if (build === undefined || smoke === undefined || pack === undefined) {
    throw new Error('The build has no smoke or package step.')
  }
  return [build, smoke, pack]
}

function publish(
  tools: Tools,
  version: string,
  commit: string,
  callbacks: {
    readonly onFreshZipPrepared?: (hadPreExistingZip: boolean) => void
    readonly onPackageSucceeded?: (zipPath: string) => void
  } = {},
): { readonly zip: string; readonly modlPath?: string | undefined } {
  const zip = join(tools.root, 'release', packageName(version))
  const [build, smoke, pack] = resolveBuildTuple(tools.root)
  const receiptPath = createInvocationReceiptPath(tools.root, 'studio')
  try {
    if (!tools.run(withReceiptArg(build, receiptPath))) {
      throw new Error('The build failed.')
    }
    assertBuiltVersionMatches(tools.root, version)
    if (!tools.run(withReceiptArg(smoke, receiptPath))) {
      throw new Error('The browser smoke check failed.')
    }
    unchanged(tools, commit, 'while it built')
    callbacks.onFreshZipPrepared?.(existsSync(zip))
    if (!tools.run(withReceiptArg(pack, receiptPath)) || !existsSync(zip)) {
      throw new Error('The package failed.')
    }
    callbacks.onPackageSucceeded?.(zip)
  } finally {
    rmSync(receiptPath, { force: true })
  }
  const modlPath = stampOptionalIgnitionRelease(tools, version)
  return modlPath !== undefined ? { zip, modlPath } : { zip }
}

/** Removes a tag this run made, and says truthfully whether that worked. */
function untag(
  tools: Tools,
  tag: string,
  why: string,
  options?: { readonly hasExistingZip?: boolean },
): never {
  const removed = tools.git(['tag', '-d', tag]) !== undefined
  const zipNote = options?.hasExistingZip ? 'with an unqualified or mismatched zip' : 'with no zip'
  throw new Error(
    removed
      ? `${why} The tag ${tag} was removed, so nothing was released. Fix it, commit, and run the release again.`
      : `${why} The tag ${tag} couldn't be removed, so it's still there, ${zipNote}. Fix the problem and run: pnpm release finish. Or remove the tag with: git tag -d ${tag}`,
  )
}

function copyAll(tools: Tools, zip: string, directory: string): number {
  try {
    for (const file of [zip, `${zip}.sha256`]) {
      const outcome = placeCopy(file, directory)
      const verb = outcome === 'copied' ? 'Copied to' : 'Already in'
      tools.write(`  ${verb} ${join(directory, basename(file))}\n`)
    }
    tools.write(
      '  It is backed up once the share or OneDrive has synced it; check it shows as synced.\n',
    )
    return 0
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error)
    tools.write(
      `  The copy failed: ${reason}\n  The release stands. Fix that, then run: pnpm release finish\n`,
    )
    return 1
  }
}

export interface ReleaseEvidenceArtifact {
  readonly path: string
  readonly kind:
    | 'classic-page-zip'
    | 'player-zip'
    | 'ignition-modl'
    | 'android-apk'
    | 'npm-tarball'
    | 'other'
  readonly sha256: string
  readonly bytes: number
}

export interface ReleaseEvidenceManifest {
  readonly schema: 'rondo-release-evidence-v1'
  readonly version: string
  readonly commit: string
  readonly generatedAt: string
  readonly artifacts: readonly ReleaseEvidenceArtifact[]
  readonly releaseChecks: readonly string[]
  readonly guaranteesCovered: readonly string[]
  readonly guaranteeEvidenceSha256?: string | undefined
}

function classifyReleaseArtifact(filePath: string): ReleaseEvidenceArtifact['kind'] {
  const name = basename(filePath).toLowerCase()
  if (name.endsWith('.modl')) {
    return 'ignition-modl'
  }
  if (name.endsWith('.apk') || name.endsWith('.aab')) {
    return 'android-apk'
  }
  if (name.endsWith('.tgz')) {
    return 'npm-tarball'
  }
  if (name.includes('player') && name.endsWith('.zip')) {
    return 'player-zip'
  }
  if (name.endsWith('.zip')) {
    return 'classic-page-zip'
  }
  return 'other'
}

/** The files `ARTIFACTS_SETTING` names, as absolute paths; each must exist and be deliverable. */
function declaredArtifacts(tools: Tools): readonly string[] {
  const names = (tools.env[ARTIFACTS_SETTING] ?? '').split(',').map((name) => name.trim())
  return names.filter(Boolean).map((name) => {
    const path = resolve(tools.root, name)
    if (!existsSync(path)) {
      throw new Error(`${name}, which ${ARTIFACTS_SETTING} says this release delivers, is missing.`)
    }
    if (!statSync(path).isFile() || classifyReleaseArtifact(path) === 'other') {
      throw new Error(`${name}, named by ${ARTIFACTS_SETTING}, is not a release artifact.`)
    }
    return path
  })
}

/**
 * Builds a verifiable artifact-SHA256 → M1–M11 evidence manifest for a release (R13.C1). Every path
 * must exist: an artifact left out silently would ship without evidence.
 */
export function buildReleaseEvidenceManifest(options: {
  readonly root: string
  readonly version: string
  readonly commit: string
  readonly artifactPaths: readonly string[]
  readonly generatedAt?: string | undefined
}): ReleaseEvidenceManifest {
  if (options.artifactPaths.length === 0) {
    throw new Error(`Release ${options.version} has no artifacts to list in its evidence manifest.`)
  }
  const artifacts = options.artifactPaths.map((p): ReleaseEvidenceArtifact => {
    if (!existsSync(p)) {
      throw new Error(`Release artifact ${relative(options.root, p)} is missing.`)
    }
    return {
      path: relative(options.root, p).replaceAll('\\', '/'),
      kind: classifyReleaseArtifact(p),
      sha256: sha256(p),
      bytes: statSync(p).size,
    }
  })
  const evidencePath = join(options.root, 'docs', 'verifiability', 'guarantee-evidence.json')
  let guaranteesCovered: string[] = []
  let guaranteeEvidenceSha256: string | undefined
  if (existsSync(evidencePath)) {
    guaranteeEvidenceSha256 = sha256(evidencePath)
    const parsed = parseGuaranteeEvidenceEntries(readFileSync(evidencePath, 'utf8'))
    guaranteesCovered = [...parsed.ids]
  }
  return {
    schema: 'rondo-release-evidence-v1',
    version: options.version,
    commit: options.commit,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    artifacts,
    releaseChecks: getReleaseSteps(options.root).checks.map((step) => step.id),
    guaranteesCovered,
    ...(guaranteeEvidenceSha256 !== undefined ? { guaranteeEvidenceSha256 } : {}),
  }
}

/** Writes `release-evidence-manifest.json` beside the packaged release artifacts. */
export function writeReleaseEvidenceManifest(
  manifest: ReleaseEvidenceManifest,
  outputPath: string,
): void {
  writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

interface ReleaseSigningEnv {
  readonly privateKeyPem: string
  readonly publicKeyPem: string
  readonly keyId: string
}

function readReleaseSigningEnv(env: NodeJS.ProcessEnv): ReleaseSigningEnv | undefined {
  const privateKeyPem = env['RONDO_RELEASE_SIGNING_PRIVATE_KEY_PEM']?.trim() ?? ''
  const publicKeyPem = env['RONDO_RELEASE_SIGNING_PUBLIC_KEY_PEM']?.trim() ?? ''
  const keyId = env['RONDO_RELEASE_SIGNING_KEY_ID']?.trim() ?? ''
  const requireSig = env['RONDO_RELEASE_REQUIRE_SIGNATURE']?.trim() === '1'
  const populated = [privateKeyPem, publicKeyPem, keyId].filter((v) => v !== '').length
  if (populated === 0) {
    if (requireSig) {
      throw new Error(
        'RONDO_RELEASE_REQUIRE_SIGNATURE=1 is set, but release signing keys are not configured.',
      )
    }
    return undefined
  }
  if (populated !== 3) {
    throw new Error(
      'Incomplete release signing configuration: set RONDO_RELEASE_SIGNING_PRIVATE_KEY_PEM, RONDO_RELEASE_SIGNING_PUBLIC_KEY_PEM, and RONDO_RELEASE_SIGNING_KEY_ID together.',
    )
  }
  return { privateKeyPem, publicKeyPem, keyId }
}

function gateReceiptsFilePath(root: string, commit: string): string {
  return join(root, 'release', `.gate-receipts.${commit.slice(0, 12)}.json`)
}

function saveGateReceipts(
  root: string,
  commit: string,
  receipts: readonly QualificationGateReceipt[],
): void {
  const path = gateReceiptsFilePath(root, commit)
  mkdirSync(join(root, 'release'), { recursive: true })
  writeFileSync(path, `${JSON.stringify({ commit, receipts }, null, 2)}\n`, 'utf8')
}

function qualifiedArtifactFilePath(root: string, commit: string): string {
  return join(root, 'release', `.qualified-artifact.${commit.slice(0, 12)}.json`)
}

function saveQualifiedArtifactReceipt(
  root: string,
  commit: string,
  version: string,
  zip: string,
  declared: readonly string[],
  modlPath?: string,
  requireModl = false,
): void {
  if (requireModl && (modlPath === undefined || !existsSync(modlPath))) {
    throw new Error(
      `Release qualification failed: E1_RELEASE_WITH_IGNITION=1 requires an existing Ignition .modl artifact for ${version}.`,
    )
  }
  if (modlPath !== undefined && !existsSync(modlPath)) {
    throw new Error(
      `Release qualification failed: Ignition .modl artifact ${basename(modlPath)} does not exist on disk.`,
    )
  }
  const path = qualifiedArtifactFilePath(root, commit)
  mkdirSync(join(root, 'release'), { recursive: true })
  writeFileSync(
    path,
    `${JSON.stringify(
      {
        commit,
        version,
        zipName: basename(zip),
        zipSha256: sha256(zip),
        ...(modlPath !== undefined
          ? { modlName: basename(modlPath), modlSha256: sha256(modlPath) }
          : {}),
        declaredArtifacts: declared.map((artifact) => ({
          path: relative(root, artifact).replaceAll('\\', '/'),
          sha256: sha256(artifact),
        })),
      },
      null,
      2,
    )}\n`,
    'utf8',
  )
}

function readQualifiedModlPath(root: string, commit: string, version: string): string | undefined {
  const receiptPath = qualifiedArtifactFilePath(root, commit)
  if (!existsSync(receiptPath)) {
    return undefined
  }
  const parsed = JSON.parse(readFileSync(receiptPath, 'utf8')) as {
    readonly commit?: unknown
    readonly version?: unknown
    readonly modlName?: unknown
    readonly modlSha256?: unknown
  }
  if (
    parsed.commit !== commit ||
    parsed.version !== version ||
    typeof parsed.modlName !== 'string' ||
    typeof parsed.modlSha256 !== 'string'
  ) {
    return undefined
  }
  const modlPath = join(root, 'release', parsed.modlName)
  if (!existsSync(modlPath) || sha256(modlPath) !== parsed.modlSha256) {
    throw new Error(
      `Ignition .modl artifact ${parsed.modlName} is missing or changed since qualification.`,
    )
  }
  return modlPath
}

/** The declared artifacts this release was qualified with, refused if any is missing or changed. */
function readQualifiedArtifacts(root: string, commit: string, version: string): readonly string[] {
  const parsed = JSON.parse(readFileSync(qualifiedArtifactFilePath(root, commit), 'utf8')) as {
    readonly commit?: unknown
    readonly version?: unknown
    readonly declaredArtifacts?: unknown
  }
  const entries = parsed.declaredArtifacts
  if (parsed.commit !== commit || parsed.version !== version || !Array.isArray(entries)) {
    throw new Error(`The qualified artifact receipt doesn't describe ${version} at this commit.`)
  }
  return entries.map((entry: { readonly path?: unknown; readonly sha256?: unknown } | null) => {
    if (typeof entry?.path !== 'string' || typeof entry.sha256 !== 'string') {
      throw new Error(`The qualified artifact receipt for ${version} is malformed.`)
    }
    const path = resolve(root, entry.path)
    if (!existsSync(path) || sha256(path) !== entry.sha256) {
      throw new Error(`Release artifact ${entry.path} is missing or changed since qualification.`)
    }
    return path
  })
}

/** Everything a release delivers: its zip, its Ignition module, then the declared artifacts. */
function deliveredArtifacts(
  tools: Tools,
  version: string,
  commit: string,
  zip: string,
): { readonly paths: readonly string[]; readonly hasModl: boolean } {
  const modlPath = readQualifiedModlPath(tools.root, commit, version)
  if (tools.env['E1_RELEASE_WITH_IGNITION'] === '1' && modlPath === undefined) {
    throw new Error(
      `Release qualification admission failed: E1_RELEASE_WITH_IGNITION=1 requires a qualified Ignition .modl artifact receipt for ${version}.`,
    )
  }
  const qualified = readQualifiedArtifacts(tools.root, commit, version)
  const unqualified = declaredArtifacts(tools).find((path) => !qualified.includes(path))
  if (unqualified !== undefined) {
    throw new Error(
      `${relative(tools.root, unqualified)} was not qualified with ${version}. Release a new version to deliver it.`,
    )
  }
  return {
    paths: [zip, ...(modlPath === undefined ? [] : [modlPath]), ...qualified],
    hasModl: modlPath !== undefined,
  }
}

function verifyPreExistingReleaseZip(
  root: string,
  commit: string,
  version: string,
  zip: string,
): void {
  const receiptPath = qualifiedArtifactFilePath(root, commit)
  if (!existsSync(receiptPath)) {
    throw new Error(
      `Release finish refused: pre-existing ${basename(zip)} has no qualified artifact receipt for commit ${commit.slice(0, 12)}. Remove the unverified archive and re-run pnpm release finish on a clean tree to rebuild from the tagged commit.`,
    )
  }
  const parsed = JSON.parse(readFileSync(receiptPath, 'utf8')) as {
    readonly commit?: unknown
    readonly version?: unknown
    readonly zipName?: unknown
    readonly zipSha256?: unknown
  }
  const actualSha = sha256(zip)
  if (
    parsed.commit !== commit ||
    parsed.version !== version ||
    parsed.zipName !== basename(zip) ||
    parsed.zipSha256 !== actualSha
  ) {
    const expectedSha = typeof parsed.zipSha256 === 'string' ? parsed.zipSha256 : 'missing'
    throw new Error(
      `Release finish refused: ${basename(zip)} (sha256 ${actualSha}) does not match the qualified artifact digest recorded for ${version} (${expectedSha}).`,
    )
  }
}

function loadSavedGateReceipts(
  root: string,
  commit: string,
): readonly QualificationGateReceipt[] | undefined {
  const path = gateReceiptsFilePath(root, commit)
  if (!existsSync(path)) {
    return undefined
  }
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
    readonly commit?: unknown
    readonly receipts?: unknown
  }
  if (parsed.commit !== commit || !Array.isArray(parsed.receipts)) {
    return undefined
  }
  return parsed.receipts as readonly QualificationGateReceipt[]
}

function writeAndAdmitQualificationStatement(options: {
  readonly tools: Tools
  readonly version: string
  readonly commit: string
  readonly artifactPaths: readonly string[]
  readonly hasModl: boolean
  readonly gateReceipts: readonly QualificationGateReceipt[]
}): void {
  const evidencePath = join(options.tools.root, 'docs', 'verifiability', 'guarantee-evidence.json')
  if (!existsSync(evidencePath)) {
    throw new Error(
      'Release qualification admission failed: missing docs/verifiability/guarantee-evidence.json.',
    )
  }
  const checkSteps = steps(options.tools.root).checks
  const requiredGateIds = checkSteps.map((step) => step.id)
  if (options.hasModl) {
    requiredGateIds.push('ignition-modl-build')
  }
  const statement = buildQualificationStatement({
    root: options.tools.root,
    version: options.version,
    commit: options.commit,
    artifactPaths: options.artifactPaths,
    gateReceipts: options.gateReceipts,
  })
  const signing = readReleaseSigningEnv(options.tools.env)
  const signedEnvelope: SignedQualificationEnvelope | undefined =
    signing !== undefined
      ? signQualificationStatement(statement, signing.privateKeyPem, signing.keyId)
      : undefined
  const admission = admitReleaseByDigest({
    root: options.tools.root,
    statement,
    expectedCommit: options.commit,
    requiredGateIds,
    ...(signedEnvelope !== undefined && signing !== undefined
      ? { signedEnvelope, publicKeyPem: signing.publicKeyPem, requireSignature: true }
      : {}),
  })
  if (!admission.admitted) {
    throw new Error(`Artifact digest admission failed: ${admission.failures.join('; ')}`)
  }
  writeFileSync(
    join(options.tools.root, 'release', 'release-qualification-statement.json'),
    `${JSON.stringify(statement, null, 2)}\n`,
    'utf8',
  )
  if (signedEnvelope !== undefined) {
    writeFileSync(
      join(options.tools.root, 'release', 'release-qualification-statement.sig.json'),
      `${JSON.stringify(signedEnvelope, null, 2)}\n`,
      'utf8',
    )
  }
}

function writeReleaseManifestAndAdmit(options: {
  readonly tools: Tools
  readonly version: string
  readonly commit: string
  readonly zip: string
  readonly gateReceipts: readonly QualificationGateReceipt[]
}): void {
  const { tools, version, commit, zip, gateReceipts } = options
  const { paths: artifactPaths, hasModl } = deliveredArtifacts(tools, version, commit, zip)
  const manifest = buildReleaseEvidenceManifest({
    root: tools.root,
    version,
    commit,
    artifactPaths,
  })
  writeReleaseEvidenceManifest(
    manifest,
    join(tools.root, 'release', 'release-evidence-manifest.json'),
  )
  writeAndAdmitQualificationStatement({
    tools,
    version,
    commit,
    artifactPaths,
    hasModl,
    gateReceipts,
  })
}

function copyAndAdvise(
  tools: Tools,
  version: string,
  zip: string,
  directory: string | undefined,
  gateReceipts: readonly QualificationGateReceipt[],
  alreadyQualified = false,
): number {
  const name = relative(tools.root, zip)
  const commit = headCommit(tools) ?? 'unknown'
  try {
    writeChecksum(zip)
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error)
    tools.write(
      `  ${name}\n  Its .sha256 couldn't be written: ${reason}\n  The release stands. Fix that, then run: pnpm release finish\n`,
    )
    return 1
  }
  if (!alreadyQualified) {
    try {
      writeReleaseManifestAndAdmit({ tools, version, commit, zip, gateReceipts })
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error)
      tools.write(
        `  ${name}\n  Release qualification admission failed: ${reason}\n  Fix the qualification issue, then run: pnpm release finish\n`,
      )
      return 1
    }
  }
  tools.write(`  ${name}\n  sha256 ${sha256(zip)}  (also in ${basename(zip)}.sha256)\n`)
  let exitCode = 0
  if (directory === undefined) {
    tools.write(
      '  Not copied anywhere (--no-copy). Keep the zip and its .sha256 somewhere backed up.\n',
    )
  } else {
    exitCode = copyAll(tools, zip, directory)
  }
  tools.write(
    `\nNext: upload ${name} at Manage Content - Classic Pages > Upload HTML Content, then check that the page's header says Version ${version}.\n`,
  )
  if (tools.git(['remote', 'get-url', 'origin']) !== undefined) {
    tools.write(`Share the tag: git push origin v${version}\n`)
  }
  return exitCode
}

/** A lock in release/, so two releases can't run at once in one clone. */
function withLock(tools: Tools, work: () => number): number {
  const directory = join(tools.root, 'release')
  mkdirSync(directory, { recursive: true })
  const lock = join(directory, '.release.lock')
  try {
    writeFileSync(lock, `${process.pid}\n`, { flag: 'wx' })
  } catch (error: unknown) {
    if (isNodeError(error, 'EEXIST')) {
      const holder = readFileSync(lock, 'utf8').trim()
      throw new Error(
        `Another release is running here (process ${holder}), or one stopped without cleaning up, such as after Ctrl+C. If that process is gone (Windows: tasklist /FI "PID eq ${holder}"; elsewhere: ps -p ${holder}), delete ${relative(tools.root, lock)}, then run pnpm release to see where things stand.`,
      )
    }
    throw error
  }
  try {
    return work()
  } finally {
    rmSync(lock, { force: true })
  }
}

/** HEAD is still `commit` with nothing uncommitted: what was checked is what gets released. */
function unchanged(tools: Tools, commit: string, when: string): void {
  const reasons = [
    ...(headCommit(tools) === commit ? [] : ['HEAD moved to another commit.']),
    ...(tools.must(STATUS_ARGS) === '' ? [] : ['Files changed, or new ones appeared.']),
  ]
  if (reasons.length > 0) {
    throw new Error(`The repository changed ${when}.\n\n${reasons.join('\n')}`)
  }
}

function enforcePreTagAdmission(options: {
  readonly root: string
  readonly env: NodeJS.ProcessEnv
  readonly version: string
  readonly commit: string
  readonly checkSteps: readonly Step[]
  readonly gateReceipts: readonly QualificationGateReceipt[]
}): void {
  const evidenceRel = join('docs', 'verifiability', 'guarantee-evidence.json')
  const evidenceAbs = join(options.root, evidenceRel)
  if (!existsSync(evidenceAbs)) {
    throw new Error(
      `Release admission refused before tagging: missing ${evidenceRel}. Restore verified guarantee evidence before releasing.`,
    )
  }
  const statement = buildQualificationStatement({
    root: options.root,
    version: options.version,
    commit: options.commit,
    artifactPaths: [evidenceAbs],
    gateReceipts: options.gateReceipts,
  })
  const signing = readReleaseSigningEnv(options.env)
  const signedEnvelope =
    signing !== undefined
      ? signQualificationStatement(statement, signing.privateKeyPem, signing.keyId)
      : undefined
  const decision = admitReleaseByDigest({
    root: options.root,
    statement,
    expectedCommit: options.commit,
    requiredGateIds: options.checkSteps.map((step) => step.id),
    ...(signedEnvelope !== undefined && signing !== undefined
      ? { signedEnvelope, publicKeyPem: signing.publicKeyPem, requireSignature: true }
      : {}),
  })
  if (!decision.admitted) {
    throw new Error(
      `Release admission refused before tagging:\n- ${decision.failures.join('\n- ')}`,
    )
  }
}

function executeReleaseCheckReceipts(
  tools: Tools,
  checkSteps: readonly Step[],
  commit: string,
): readonly QualificationGateReceipt[] {
  const gateReceipts: QualificationGateReceipt[] = []
  for (const step of checkSteps) {
    const passed = tools.run(step)
    gateReceipts.push({
      id: step.id,
      status: passed ? 'passed' : 'failed',
      exitCode: passed ? 0 : 1,
      inputDigest: commit,
    })
    if (!passed) {
      throw new Error('Nothing was released. Fix the checks above, commit, and run it again.')
    }
  }
  return gateReceipts
}

function appendModlBuildReceipt(
  gateReceipts: readonly QualificationGateReceipt[],
  modlPath: string | undefined,
  commit: string,
): readonly QualificationGateReceipt[] {
  if (modlPath === undefined) {
    return gateReceipts
  }
  return [
    ...gateReceipts,
    { id: 'ignition-modl-build', status: 'passed', exitCode: 0, inputDigest: commit },
  ]
}

function canStandAfterPublishFailure(options: {
  readonly zipExists: boolean
  readonly packageSucceeded: boolean
  readonly buildAndSmokePassed: boolean
  readonly hadPreExistingZip: boolean
}): boolean {
  if (!options.zipExists) {
    return false
  }
  // A pre-existing stale archive can ONLY stand if packaging itself succeeded (proving byte match);
  // a brand-new archive written after build+smoke passed can stand if pack crashed post-save.
  return options.packageSucceeded || (options.buildAndSmokePassed && !options.hadPreExistingZip)
}

function persistReleaseReceipts(options: {
  readonly tools: Tools
  readonly commit: string
  readonly version: string
  readonly zip: string
  readonly modlPath?: string | undefined
  readonly gateReceipts: readonly QualificationGateReceipt[]
  readonly ignitionRequired: boolean
}): readonly QualificationGateReceipt[] {
  const finalReceipts = appendModlBuildReceipt(
    options.gateReceipts,
    options.modlPath,
    options.commit,
  )
  saveGateReceipts(options.tools.root, options.commit, finalReceipts)
  saveQualifiedArtifactReceipt(
    options.tools.root,
    options.commit,
    options.version,
    options.zip,
    declaredArtifacts(options.tools),
    options.modlPath,
    options.ignitionRequired,
  )
  return finalReceipts
}

function publishTaggedRelease(options: {
  readonly tools: Tools
  readonly version: string
  readonly commit: string
  readonly tag: string
  readonly gateReceipts: readonly QualificationGateReceipt[]
}): {
  readonly zip: string
  readonly finalReceipts: readonly QualificationGateReceipt[]
} {
  const { tools, version, commit, tag, gateReceipts } = options
  const ignitionRequired = tools.env['E1_RELEASE_WITH_IGNITION'] === '1'
  let buildAndSmokePassed = false
  let hadPreExistingZip = false
  let packageSucceeded = false
  let publishCompleted = false
  try {
    const published = publish(tools, version, commit, {
      onFreshZipPrepared: (existedBeforePack) => {
        buildAndSmokePassed = true
        hadPreExistingZip = existedBeforePack
      },
      onPackageSucceeded: () => {
        packageSucceeded = true
      },
    })
    publishCompleted = true
    const finalReceipts = persistReleaseReceipts({
      tools,
      commit,
      version,
      zip: published.zip,
      modlPath: published.modlPath,
      gateReceipts,
      ignitionRequired,
    })
    writeReleaseManifestAndAdmit({
      tools,
      version,
      commit,
      zip: published.zip,
      gateReceipts: finalReceipts,
    })
    return { zip: published.zip, finalReceipts }
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error)
    const savedZip = join(tools.root, 'release', packageName(version))
    const canStand =
      !publishCompleted &&
      !ignitionRequired &&
      canStandAfterPublishFailure({
        zipExists: existsSync(savedZip),
        packageSucceeded,
        buildAndSmokePassed,
        hadPreExistingZip,
      })
    if (canStand) {
      try {
        persistReleaseReceipts({
          tools,
          commit,
          version,
          zip: savedZip,
          gateReceipts,
          ignitionRequired: false,
        })
      } catch (receiptError: unknown) {
        const receiptReason =
          receiptError instanceof Error ? receiptError.message : String(receiptError)
        untag(tools, tag, `${reason} (and saving qualification receipts failed: ${receiptReason})`)
      }
      throw new Error(
        `${reason} The zip for ${version} was saved, so the release stands with its tag. Run: pnpm release finish`,
        { cause: error },
      )
    }
    untag(tools, tag, reason)
  }
}

function makeRelease(tools: Tools, request: Request, bump: Bump): number {
  const directory = copyTarget(tools, request)
  // Checked again when the release is qualified; this stops a wrong path before the long checks.
  declaredArtifacts(tools)
  const repository = readRepository(tools)
  const version = nextVersion(repository.versions, bump, request.candidate)
  const taken = alreadyReleased(repository.atHead, version)
  const problems = [...repository.problems, ...(taken === undefined ? [] : [taken])]
  if (problems.length > 0) {
    throw new Error(`Nothing was released.\n\n${problems.join('\n\n')}`)
  }
  const tag = `v${version}`
  const notes = releaseNotes(version, repository.subjects)
  const count = plural(repository.subjects.length, 'commit')
  tools.write(
    `${request.dryRun ? 'Dry run: ' : ''}Release ${version} (from ${repository.latest}, ${count}), copied to ${directory ?? 'nowhere'}\n\n${notes.split('\n').slice(2).join('\n')}\n`,
  )
  const checkSteps = steps(tools.root).checks
  const gateReceipts = executeReleaseCheckReceipts(tools, checkSteps, repository.commit)
  if (request.dryRun) {
    tools.write('\nDry run: the checks passed. Nothing was tagged, built, packaged, or copied.\n')
    return 0
  }
  try {
    unchanged(tools, repository.commit, 'while the checks ran')
  } catch (error: unknown) {
    throw new Error(
      `Nothing was released: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  // GC-16.1 (SOL-18): Enforce SLSA/in-toto digest admission BEFORE creating the git tag.
  enforcePreTagAdmission({
    root: tools.root,
    env: tools.env,
    version,
    commit: repository.commit,
    checkSteps,
    gateReceipts,
  })
  tools.must(['tag', '-a', tag, '--cleanup=verbatim', '-m', notes, repository.commit])
  const { zip, finalReceipts } = publishTaggedRelease({
    tools,
    version,
    commit: repository.commit,
    tag,
    gateReceipts,
  })
  tools.write(`\nReleased ${version}\n`)
  return copyAndAdvise(tools, version, zip, directory, finalReceipts, true)
}

function verifyIgnitionFinishQualification(options: {
  readonly tools: Tools
  readonly version: string
  readonly commit: string
  readonly zip: string
  readonly preExistingZip: boolean
  readonly savedReceipts: readonly QualificationGateReceipt[] | undefined
  readonly gateReceipts: readonly QualificationGateReceipt[]
}): {
  readonly zip: string
  readonly gateReceipts: readonly QualificationGateReceipt[]
  readonly alreadyQualified: boolean
} {
  const { tools, version, commit, preExistingZip, savedReceipts } = options
  const ignitionRequired = tools.env['E1_RELEASE_WITH_IGNITION'] === '1'
  let zip = options.zip
  let gateReceipts = options.gateReceipts
  if (preExistingZip) {
    const checksumPath = `${zip}.sha256`
    const hasMismatchedChecksum =
      existsSync(checksumPath) &&
      readFileSync(checksumPath, 'utf8') !== `${sha256(zip)}  ${basename(zip)}\n`
    if (hasMismatchedChecksum && ignitionRequired) {
      throw new Error(
        `Release finish refused: ${basename(zip)} does not match ${basename(checksumPath)} under E1_RELEASE_WITH_IGNITION=1.`,
      )
    }
    if (!hasMismatchedChecksum) {
      verifyPreExistingReleaseZip(tools.root, commit, version, zip)
      if (ignitionRequired && readQualifiedModlPath(tools.root, commit, version) === undefined) {
        throw new Error(
          `Release finish refused: E1_RELEASE_WITH_IGNITION=1 requires a qualified Ignition .modl artifact receipt for ${version} at commit ${commit.slice(0, 12)}.`,
        )
      }
    }
  } else {
    unchanged(tools, commit, 'before the build')
    const built = publish(tools, version, commit)
    zip = built.zip
    gateReceipts = appendModlBuildReceipt(gateReceipts, built.modlPath, commit)
    saveQualifiedArtifactReceipt(
      tools.root,
      commit,
      version,
      zip,
      declaredArtifacts(tools),
      built.modlPath,
      ignitionRequired,
    )
  }
  if (savedReceipts === undefined || gateReceipts !== savedReceipts) {
    saveGateReceipts(tools.root, commit, gateReceipts)
  }
  if (ignitionRequired) {
    writeReleaseManifestAndAdmit({ tools, version, commit, zip, gateReceipts })
    return { zip, gateReceipts, alreadyQualified: true }
  }
  return { zip, gateReceipts, alreadyQualified: false }
}

/**
 * Completes a release whose tag is on HEAD, from any branch or a detached checkout of the tag. A zip
 * already saved is only copied after verifying its persisted qualified artifact digest; a missing
 * one is built from a clean tree and newly qualified before signing or copying.
 */
function finishRelease(tools: Tools, request: Request): number {
  const directory = copyTarget(tools, request)
  const commit = headCommit(tools)
  const version = releaseAt(strict(tools), commit)
  if (version === undefined) {
    throw new Error(
      'Nothing was finished: this commit has no release tag. Check out the tag to finish (git switch --detach v1.2.1), or release this commit with: pnpm release patch',
    )
  }
  tools.write(`Finishing ${version}\n`)
  const zip = join(tools.root, 'release', packageName(version))
  const preExistingZip = existsSync(zip)
  const ignitionRequired = tools.env['E1_RELEASE_WITH_IGNITION'] === '1'
  let finished: {
    readonly zip: string
    readonly gateReceipts: readonly QualificationGateReceipt[]
    readonly alreadyQualified: boolean
  }
  try {
    const savedReceipts = loadSavedGateReceipts(tools.root, commit)
    const initialReceipts =
      savedReceipts ?? executeReleaseCheckReceipts(tools, steps(tools.root).checks, commit)
    finished = verifyIgnitionFinishQualification({
      tools,
      version,
      commit,
      zip,
      preExistingZip,
      savedReceipts,
      gateReceipts: initialReceipts,
    })
  } catch (error: unknown) {
    if (ignitionRequired) {
      const reason = error instanceof Error ? error.message : String(error)
      untag(tools, `v${version}`, reason, { hasExistingZip: existsSync(zip) })
    }
    throw error
  }
  return copyAndAdvise(
    tools,
    version,
    finished.zip,
    directory,
    finished.gateReceipts,
    finished.alreadyQualified,
  )
}

function showStatus(tools: Tools): number {
  const repository = readRepository(tools)
  const first = repository.versions.length === 0
  tools.write(`Latest release: ${first ? 'none yet' : repository.latest}\n`)
  tools.write(`Since then: ${plural(repository.subjects.length, 'commit')}\n\n`)
  for (const bump of BUMPS) {
    const next = nextVersion(repository.versions, bump, false)
    const note = first && bump === 'major' ? '   (the usual first release)' : ''
    tools.write(`  pnpm release ${bump.padEnd(6)} makes ${next}${note}\n`)
  }
  tools.write(
    `  pnpm release minor --rc makes ${nextVersion(repository.versions, 'minor', true)}\n`,
  )
  const { atHead } = repository
  if (atHead !== undefined && !existsSync(join(tools.root, 'release', packageName(atHead)))) {
    tools.write(`\n${atHead} is tagged here but has no zip. Run: pnpm release finish\n`)
  }
  try {
    tools.write(`\nCopies go to: ${copyDirectory(tools) ?? `nowhere yet; set ${COPY_SETTING}`}\n`)
  } catch (error: unknown) {
    tools.write(`\n${error instanceof Error ? error.message : String(error)}\n`)
  }
  for (const problem of repository.problems) {
    tools.write(`\nBefore releasing: ${problem}\n`)
  }
  return 0
}

/** Runs a request against the repository at `tools.root`; returns the exit code. */
export function runRelease(tools: Tools, request: Request): number {
  switch (request.action) {
    case 'status':
      return showStatus(tools)
    case 'finish':
      return withLock(tools, () => finishRelease(tools, request))
    case 'release': {
      const { bump } = request
      if (bump === undefined) {
        throw new Error('A release needs patch, minor, or major.')
      }
      return withLock(tools, () => makeRelease(tools, request, bump))
    }
  }
}

/** Runs a step through this Node, quietly; its output is shown only when it fails. */
function runStep(root: string, step: Step): boolean {
  process.stdout.write(`  ${step.label}... `)
  const result = spawnSync(process.execPath, step.args, {
    cwd: step.cwd ?? root,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.status === 0) {
    process.stdout.write('ok\n')
    return true
  }
  const detail = `${result.stdout}${result.stderr}${result.error?.message ?? ''}`
  process.stdout.write(`failed\n\n${detail}\n`)
  return false
}

function main(): void {
  const request = parseRequest(process.argv.slice(2))
  if (typeof request === 'string') {
    process.stderr.write(`${request}\n`)
    process.exit(1)
  }
  const root = resolve('.')
  const tools: Tools = {
    root,
    git: gitAt(root),
    must: mustGitAt(root),
    run: (step) => runStep(root, step),
    write: (text) => process.stdout.write(text),
    env: process.env,
  }
  try {
    process.exitCode = runRelease(tools, request)
  } catch (error: unknown) {
    process.stderr.write(`\n${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}

if (import.meta.main) {
  main()
}
