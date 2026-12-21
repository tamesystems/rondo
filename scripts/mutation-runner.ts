import { spawn, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { gitAt } from '../packages/rondo-packager/src/index.ts'
import { compareCodePoints } from './oxc-ast.ts'

// Shared isolated-copy Vitest execution runner used by both handcrafted mutation checks
// (`scripts/mutation-check.ts`) and the Tier-0 Oxc AST mutation ratchet (`scripts/ast-mutate.ts`).

export const DEFAULT_OUTPUT_BYTES_MAX = 64 * 1024 * 1024

// `mutants.test.ts` fails on any applied handcrafted mutant by design, so it would "kill" every
// one of them; `.verifiability-cache` and `dist` are local build/cache artifacts.
const SKIPPED_ENTRIES = new Set([
  'node_modules',
  'dist',
  '.git',
  '.env.local',
  '.xstate-test',
  '.verifiability-cache',
  'mutants.test.ts',
])

export type Verdict =
  | {
      readonly kind: 'killed'
      readonly by: string
      /** Other tests that also killed it in an unbailed run, in output order. */
      readonly others?: readonly string[]
    }
  | { readonly kind: 'crashed'; readonly by: string; readonly detail: string }
  | { readonly kind: 'survived' }
  | { readonly kind: 'inconclusive'; readonly reason: string }

const UNHANDLED_ERROR_RE =
  /(?:^|\r?\n)\s*(?:⎯+\s*Unhandled Errors?\s*⎯+|Unhandled\s+(?:Error|Rejection)\b|Errors\s+[1-9]\d*\s+error)/m

interface ErrorCauseSummary {
  readonly name: string
  readonly detail: string
}

function extractFailureBlock(output: string, matchIndex: number): string {
  const tail = output.slice(matchIndex)
  const divider = tail.search(/\r?\n\s*⎯{4,}|\r?\n\s*FAIL\s+\S/)
  return divider > 0 ? tail.slice(0, divider) : tail
}

function extractRootCause(block: string): ErrorCauseSummary | undefined {
  let root: ErrorCauseSummary | undefined
  for (const match of block.matchAll(/^\s*Caused by:\s*(\w+)(.*)$/gm)) {
    const [, name, detail = ''] = match
    if (name !== undefined) {
      root = { name, detail }
    }
  }
  return root
}

function isBehavioralRootCause(cause: ErrorCauseSummary): boolean {
  if (cause.name === 'AssertionError') {
    return true
  }
  return cause.name === 'Error' && cause.detail.trim() === ': Property failed by returning false'
}

function classifyFailureCause(
  outer: ErrorCauseSummary,
  block: string,
): { readonly kind: 'killed' } | { readonly kind: 'crashed'; readonly detail: string } {
  const root = extractRootCause(block)
  if (root !== undefined) {
    return isBehavioralRootCause(root)
      ? { kind: 'killed' }
      : { kind: 'crashed', detail: `${root.name}${root.detail}` }
  }
  if (outer.name === 'AssertionError') {
    return { kind: 'killed' }
  }
  // Fail closed on causeless wrappers (including causeless ModelTestFailureError or fast-check errors)
  // and any non-AssertionError runtime failure.
  return { kind: 'crashed', detail: `${outer.name}${outer.detail}` }
}

function readEarlyRunVerdict(status: number | null, output: string): Verdict | undefined {
  if (UNHANDLED_ERROR_RE.test(output)) {
    return { kind: 'inconclusive', reason: 'unhandled error(s) during test run' }
  }
  if (status === 0) {
    return { kind: 'survived' }
  }
  if (status === null) {
    return { kind: 'inconclusive', reason: 'timed out' }
  }
  if (output.includes('Test timed out')) {
    return { kind: 'inconclusive', reason: 'a test timed out' }
  }
  return undefined
}

/**
 * A kill needs a named test whose root error cause is an assertion failure (or a `fast-check`
 * false-returning property / assertion counterexample). Unhandled errors, timeouts, runtime
 * crashes (even when wrapped inside `fast-check`'s `Error: Property failed after...`), or files
 * that fail to load are never credited as behavioral kills.
 */
export function readRun(status: number | null, output: string): Verdict {
  const early = readEarlyRunVerdict(status, output)
  if (early !== undefined) {
    return early
  }
  const verdicts = status === 1 ? namedFailures(output) : []
  // Without --bail several tests can fail: any assertion kill outranks a crash elsewhere, which may
  // be an unrelated test tripping over the same break first.
  const kills = verdicts.flatMap((verdict) => (verdict.kind === 'killed' ? [verdict.by] : []))
  const [by, ...others] = kills
  if (by !== undefined) {
    return others.length === 0 ? { kind: 'killed', by } : { kind: 'killed', by, others }
  }
  return (
    verdicts[0] ?? { kind: 'inconclusive', reason: `exit ${status} with no failing test named` }
  )
}

function namedFailures(output: string): Verdict[] {
  const verdicts: Verdict[] = []
  // Vitest prints consecutive FAIL headings for tests that share the same error block.
  const failureGroup = /^((?:[ \t]*FAIL[ \t]+\S.* > .+\r?\n)+)\s*(?!FAIL\b)(\w+)(.*)/gm
  for (const failed of output.matchAll(failureGroup)) {
    const [, headings, cause, detail = ''] = failed
    if (headings === undefined || cause === undefined) {
      continue
    }
    const classified = classifyFailureCause(
      { name: cause, detail },
      extractFailureBlock(output, failed.index + headings.length),
    )
    for (const heading of headings.trimEnd().split(/\r?\n/)) {
      const by = heading.replace(/^[ \t]*FAIL[ \t]+/, '')
      verdicts.push({ ...classified, by })
    }
  }
  return verdicts
}

function workspaceNodeModules(rootDir: string): string[] {
  const dirs = ['node_modules']
  for (const group of ['apps', 'packages']) {
    const groupPath = join(rootDir, group)
    if (!existsSync(groupPath)) {
      continue
    }
    for (const entry of readdirSync(groupPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const rel = join(group, entry.name, 'node_modules')
      if (existsSync(join(rootDir, rel))) {
        dirs.push(rel)
      }
    }
  }
  return dirs
}

/** Creates an isolated throwaway workspace copy with junction-linked `node_modules`. */
export function copyWorkspaceForMutants(rootDir: string, prefix = 'e1-pages-mut-'): string {
  // Resolve canonical path (e.g. expanding Windows 8.3 short paths like RUNNER~1) so Vitest
  // module IDs match Vite's `import.meta.dirname` alias paths inside the throwaway copy.
  const rawCopy = mkdtempSync(join(tmpdir(), prefix))
  const copy = typeof realpathSync.native === 'function' ? realpathSync.native(rawCopy) : rawCopy
  cpSync(rootDir, copy, {
    recursive: true,
    filter: (path) => {
      const name = basename(path)
      return !SKIPPED_ENTRIES.has(name) && !name.startsWith('repomix') && !name.endsWith('.zip')
    },
  })
  // Junctions on Windows need no administrator rights or Developer Mode; ignored elsewhere.
  for (const rel of workspaceNodeModules(rootDir)) {
    symlinkSync(join(rootDir, rel), join(copy, rel), 'junction')
  }
  return copy
}

/** Unlinks `node_modules` junctions first so removing the throwaway copy cannot reach real deps. */
export function removeWorkspaceCopy(rootDir: string, copy: string): void {
  for (const rel of workspaceNodeModules(rootDir)) {
    try {
      unlinkSync(join(copy, rel))
    } catch (error: unknown) {
      console.error(`The copy at ${copy} was left in place, still linked to ${rel}:`, error)
      return
    }
  }
  rmSync(copy, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
}

export interface RunVitestOptions {
  readonly timeoutMs?: number | undefined
  readonly maxOutputBytes?: number | undefined
  readonly singleWorker?: boolean | undefined
  /** Stop at the first failing test (default). Off collects every failure, to find a kill. */
  readonly bail?: boolean | undefined
}

function buildVitestEnv(): NodeJS.ProcessEnv {
  const nodeOpts = [process.env.NODE_OPTIONS ?? '', '--no-experimental-webstorage'].join(' ').trim()
  return { ...process.env, NO_COLOR: '1', NODE_OPTIONS: nodeOpts }
}

function buildVitestArgs(
  copy: string,
  targets: readonly string[],
  singleWorker: boolean,
  bail = true,
): readonly string[] {
  const vp = join(copy, 'node_modules', 'vite-plus', 'bin', 'vp')
  return [
    vp,
    'test',
    'run',
    ...(bail ? ['--bail', '1'] : []),
    ...(singleWorker ? ['--maxWorkers=1'] : []),
    ...targets,
  ]
}

// `@xstate/test` model tests persist failing fixtures under `.xstate-test`; a fixture saved while
// one mutant is applied must never replay into the next mutant's run in the same throwaway copy.
function clearModelFailureStore(copy: string): void {
  rmSync(join(copy, '.xstate-test'), { recursive: true, force: true })
}

/** Runs Vitest synchronously inside a throwaway workspace copy (used by `mutation-check.ts`). */
export function runVitestTargetsSync(
  copy: string,
  targets: readonly string[],
  options: RunVitestOptions = {},
): Verdict {
  const timeoutMs = options.timeoutMs ?? 180_000
  const maxBuffer = options.maxOutputBytes ?? DEFAULT_OUTPUT_BYTES_MAX
  const args = buildVitestArgs(copy, targets, options.singleWorker ?? false, options.bail ?? true)
  clearModelFailureStore(copy)
  // Node runs vp itself: no pnpm shim, so no shell on Windows.
  const run = spawnSync(process.execPath, [...args], {
    cwd: copy,
    encoding: 'utf8',
    env: buildVitestEnv(),
    maxBuffer,
    timeout: timeoutMs,
  })
  return readRun(run.status, `${run.stdout ?? ''}\n${run.stderr ?? ''}`)
}

/** Runs Vitest asynchronously inside a throwaway workspace copy (used by parallel `ast-mutate.ts`). */
export function runVitestTargetsAsync(
  copy: string,
  targets: readonly string[],
  options: RunVitestOptions = {},
): Promise<Verdict> {
  const timeoutMs = options.timeoutMs ?? 60_000
  const maxBytes = options.maxOutputBytes ?? 32 * 1024 * 1024
  const args = buildVitestArgs(copy, targets, options.singleWorker ?? true, options.bail ?? true)
  clearModelFailureStore(copy)
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [...args], {
      cwd: copy,
      env: buildVitestEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < maxBytes) {
        stdout += chunk.toString('utf8')
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < maxBytes) {
        stderr += chunk.toString('utf8')
      }
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise(readRun(timedOut ? null : code, `${stdout}\n${stderr}`))
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolvePromise(readRun(null, `${stdout}\n${stderr}`))
    })
  })
}

export function describeVerdictFailure(verdict: Verdict): string {
  switch (verdict.kind) {
    case 'killed':
      return `failing test: ${verdict.by}`
    case 'crashed':
      return `crashed test: ${verdict.by} (${verdict.detail})`
    case 'inconclusive':
      return `inconclusive (${verdict.reason})`
    case 'survived':
      return 'passed'
  }
}

/**
 * Clean-suite preflight: verifies the unmutated workspace copy passes the target test suite so a
 * pre-existing failure, crash, or timeout can never be miscredited as a mutant kill.
 */
export async function verifyCleanBaselineAsync(
  copy: string,
  targets: readonly string[],
  runTargets: (copyDir: string, testTargets: readonly string[]) => Promise<Verdict> = (c, t) =>
    runVitestTargetsAsync(c, t, { timeoutMs: 120_000, singleWorker: true }),
): Promise<void> {
  const verdict = await runTargets(copy, targets)
  if (verdict.kind !== 'survived') {
    const scope = targets.length > 0 ? targets.join(', ') : 'full suite'
    throw new Error(
      `Clean-suite preflight failed with no mutant applied (${scope}; ${describeVerdictFailure(verdict)}). Mutation kills would be meaningless.`,
    )
  }
}

export interface ChangedRefContext {
  readonly explicitRef?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly git: (args: readonly string[]) => string | undefined
}

function resolveExplicitCommit(git: ChangedRefContext['git'], explicitRef: string): string {
  const commit = git(['rev-parse', '--verify', '--end-of-options', `${explicitRef}^{commit}`])
  if (commit === undefined) {
    throw new Error(`No commit for mutation baseline ${explicitRef}`)
  }
  return commit
}

const ZERO_SHA_RE = /^0+$/

function isCiEnvironment(env: Readonly<Record<string, string | undefined>>): boolean {
  return (
    env['CI'] === 'true' ||
    env['CI'] === '1' ||
    (env['GITHUB_BASE_REF']?.trim() ?? '') !== '' ||
    (env['GITHUB_EVENT_BEFORE']?.trim() ?? '') !== ''
  )
}

function resolveCiBaseCommit(
  git: ChangedRefContext['git'],
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const baseBranch = env['GITHUB_BASE_REF']?.trim()
  if (baseBranch !== undefined && baseBranch !== '') {
    return (
      git(['merge-base', `origin/${baseBranch}`, 'HEAD']) ?? git(['merge-base', baseBranch, 'HEAD'])
    )
  }
  const eventBefore = env['GITHUB_EVENT_BEFORE']?.trim()
  if (eventBefore !== undefined && eventBefore !== '' && !ZERO_SHA_RE.test(eventBefore)) {
    return git(['rev-parse', '--verify', '--end-of-options', `${eventBefore}^{commit}`])
  }
  // Unknown CI push range (new branch, force-push, or missing GITHUB_EVENT_BEFORE): fail closed
  // by returning undefined so callers execute a full cold sweep instead of guessing HEAD~1.
  return undefined
}

/**
 * Resolves the git diff base commit for `--changed` mutation runs:
 * 1. Explicit `--base=<ref>` or positional ref (must resolve to a commit).
 * 2. GitHub Actions pull request (`GITHUB_BASE_REF`): merge-base with `origin/<base>` (or `<base>`).
 * 3. GitHub Actions push (`GITHUB_EVENT_BEFORE`): exact pre-push commit SHA (returns `undefined`
 *    for unknown/zero/unreachable CI ranges so callers fall back to a full cold sweep).
 * 4. Local checkout: latest `v*` release tag, falling back to `HEAD~1`.
 */
export function resolveChangedBaseRef(context: ChangedRefContext): string | undefined {
  const { explicitRef, env = process.env, git } = context
  if (explicitRef !== undefined) {
    return resolveExplicitCommit(git, explicitRef)
  }
  if (isCiEnvironment(env)) {
    return resolveCiBaseCommit(git, env)
  }
  const tag = git(['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*'])
  if (tag !== undefined) {
    return git(['rev-parse', '--verify', '--end-of-options', `${tag}^{commit}`])
  }
  return git(['rev-parse', '--verify', 'HEAD~1^{commit}'])
}

/** Lists all modified and untracked repo-relative paths relative to `baseCommit`. */
export function listChangedFiles(
  rootDir: string,
  explicitRef?: string,
): readonly string[] | undefined {
  const entries = listChangedFilesWithStatus(rootDir, explicitRef)
  if (entries === undefined) {
    return undefined
  }
  return [...new Set(entries.map((entry) => entry.path))].sort(compareCodePoints)
}

export interface ChangedFileEntry {
  readonly path: string
  readonly status: 'added' | 'modified' | 'deleted'
}

const STATUS_RANK: Record<ChangedFileEntry['status'], number> = {
  added: 0,
  deleted: 1,
  modified: 2,
}

function recordChangedStatus(
  byPath: Map<string, ChangedFileEntry['status']>,
  path: string,
  status: ChangedFileEntry['status'],
): void {
  if (path === '') {
    return
  }
  const prev = byPath.get(path)
  if (prev === undefined || STATUS_RANK[status] > STATUS_RANK[prev]) {
    byPath.set(path, status)
  }
}

function statusForGitCode(kind: string | undefined): ChangedFileEntry['status'] {
  if (kind === 'A') {
    return 'added'
  }
  return kind === 'D' ? 'deleted' : 'modified'
}

/**
 * Parses `git diff --name-status -z` output alongside untracked files into deduplicated status
 * entries. Renames emit the old path as `deleted` and the new path as `added` so renamed test
 * files conservatively invalidate checks on the old path.
 */
export function parseChangedFileStatuses(
  diffNameStatusZ: string,
  untrackedZ: string,
): readonly ChangedFileEntry[] {
  const byPath = new Map<string, ChangedFileEntry['status']>()
  const tokens = diffNameStatusZ.split('\0')
  let idx = 0
  while (idx < tokens.length) {
    const code = tokens[idx]
    if (code === undefined || code === '') {
      idx += 1
      continue
    }
    const kind = code[0]
    if (kind === 'R' || kind === 'C') {
      if (kind === 'R') {
        recordChangedStatus(byPath, tokens[idx + 1] ?? '', 'deleted')
      }
      recordChangedStatus(byPath, tokens[idx + 2] ?? '', 'added')
      idx += 3
      continue
    }
    recordChangedStatus(byPath, tokens[idx + 1] ?? '', statusForGitCode(kind))
    idx += 2
  }
  for (const path of untrackedZ.split('\0')) {
    recordChangedStatus(byPath, path, 'added')
  }
  return [...byPath.entries()]
    .sort(([a], [b]) => compareCodePoints(a, b))
    .map(([path, status]) => ({ path, status }))
}

/** Lists all changed and untracked files with their git status relative to `baseCommit`. */
export function listChangedFilesWithStatus(
  rootDir: string,
  explicitRef?: string,
): readonly ChangedFileEntry[] | undefined {
  const git = gitAt(rootDir)
  const commit = resolveChangedBaseRef({ explicitRef, git })
  if (commit === undefined) {
    return undefined
  }
  const changed = git(['diff', '--name-status', '-z', commit, '--'])
  const added = git(['ls-files', '--others', '--exclude-standard', '-z'])
  if (changed === undefined || added === undefined) {
    throw new Error('Could not determine changed files; no mutation check was run.')
  }
  return parseChangedFileStatuses(changed, added)
}
