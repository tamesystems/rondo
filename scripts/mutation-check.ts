import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { MUTANTS } from './mutants.ts'
import { gitAt } from '../packages/rondo-packager/src/index.ts'

// One deliberate break at a time, in a throwaway copy, with a passing whole-suite baseline. A
// mutant no test catches is a gap unless it's triaged as equivalent. See docs/TESTING.md.

export interface Mutant {
  name: string
  file: string
  find: string
  replace: string
  /** Why surviving is correct: the change has no observable effect. */
  equivalent?: string
  /** The production invariant that rightly stops this break, by its message. */
  crashes?: string
}

const ROOT = resolve('.')
const MUTANT_TIMEOUT_MS = 180_000
const OUTPUT_BYTES_MAX = 64 * 1024 * 1024
// `mutants.test.ts` fails on any applied mutant by design, so it would "kill" every one of them.
const SKIPPED_ENTRIES = new Set([
  'node_modules',
  'dist',
  '.git',
  '.env.local',
  '.xstate-test',
  'mutants.test.ts',
])

export function appliesTo(mutant: Mutant, source: string): boolean {
  // Exactly once, so a mutant can't land on a look-alike line elsewhere in the file.
  return source.split(mutant.find).length === 2
}

export type Verdict =
  | { kind: 'killed'; by: string }
  | { kind: 'crashed'; by: string; detail: string }
  | { kind: 'survived' }
  | { kind: 'inconclusive'; reason: string }

function isAssertionKill(cause: string | undefined, detail: string): boolean {
  if (cause === 'AssertionError' || cause === 'ModelTestFailureError') {
    return true
  }
  return cause === 'Error' && detail.startsWith(': Property failed after')
}

/**
 * A kill needs a named test whose assertion failed. A timeout, a crash, or a file that wouldn't load
 * also exit non-zero, but none of them says a test noticed the break.
 */
export function readRun(status: number | null, output: string): Verdict {
  if (status === 0) {
    return { kind: 'survived' }
  }
  if (status === null) {
    return { kind: 'inconclusive', reason: 'timed out' }
  }
  if (output.includes('Test timed out')) {
    return { kind: 'inconclusive', reason: 'a test timed out' }
  }
  const failed = /^\s*FAIL\s+(\S.* > .+?)\r?\n\s*(\w+)(.*)/m.exec(output)
  const [, by, cause, detail = ''] = failed ?? []
  if (status !== 1 || by === undefined) {
    return { kind: 'inconclusive', reason: `exit ${status} with no failing test named` }
  }
  return isAssertionKill(cause, detail)
    ? { kind: 'killed', by }
    : { kind: 'crashed', by, detail: `${cause}${detail}` }
}

function workspaceNodeModules(): string[] {
  const dirs = ['node_modules']
  for (const group of ['apps', 'packages']) {
    const groupPath = join(ROOT, group)
    if (!existsSync(groupPath)) {
      continue
    }
    for (const entry of readdirSync(groupPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue
      }
      const rel = join(group, entry.name, 'node_modules')
      if (existsSync(join(ROOT, rel))) {
        dirs.push(rel)
      }
    }
  }
  return dirs
}

function copyRepository(): string {
  const copy = mkdtempSync(join(tmpdir(), 'e1-pages-mutants-'))
  cpSync(ROOT, copy, {
    recursive: true,
    filter: (path) => {
      const name = basename(path)
      return !SKIPPED_ENTRIES.has(name) && !name.startsWith('repomix') && !name.endsWith('.zip')
    },
  })
  // Junctions on Windows need no administrator rights or Developer Mode; ignored elsewhere.
  for (const rel of workspaceNodeModules()) {
    symlinkSync(join(ROOT, rel), join(copy, rel), 'junction')
  }
  return copy
}

/** The links go first, so removing the copy can't reach real node_modules through them. */
function removeCopy(copy: string): void {
  for (const rel of workspaceNodeModules()) {
    try {
      unlinkSync(join(copy, rel))
    } catch (error: unknown) {
      console.error(`The copy at ${copy} was left in place, still linked to ${rel}:`, error)
      return
    }
  }
  rmSync(copy, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
}

function runTests(copy: string, directory?: string): Verdict {
  // Node runs vp itself: no pnpm shim, so no shell on Windows. A timeout ends vp, but on Windows any
  // test workers it started may outlive it; the run is then reported inconclusive, not killed.
  const vp = join(copy, 'node_modules', 'vite-plus', 'bin', 'vp')
  const run = spawnSync(
    process.execPath,
    [vp, 'test', 'run', '--bail', '1', ...(directory === undefined ? [] : [directory])],
    {
      cwd: copy,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
      maxBuffer: OUTPUT_BYTES_MAX,
      timeout: MUTANT_TIMEOUT_MS,
    },
  )
  return readRun(run.status, `${run.stdout}\n${run.stderr}`)
}

/** A local assertion is enough evidence; a survivor or crash still gets the whole suite. */
export function testMutation(file: string, run: (directory?: string) => Verdict): Verdict {
  const local = run(dirname(file))
  return local.kind === 'killed' ? local : run()
}

export function gapIn(mutant: Mutant, verdict: Verdict): string | undefined {
  switch (verdict.kind) {
    case 'killed':
      return mutant.equivalent === undefined
        ? undefined
        : `triaged as equivalent, but killed: ${mutant.name}`
    case 'survived':
      return mutant.equivalent === undefined ? `survived: ${mutant.name}` : undefined
    case 'inconclusive':
      return `inconclusive (${verdict.reason}): ${mutant.name}`
    case 'crashed':
      return mutant.crashes !== undefined && verdict.detail.includes(mutant.crashes)
        ? undefined
        : `crashed (${verdict.by}, ${verdict.detail}): ${mutant.name}`
  }
}

/** Test or harness edits can weaken any assertion, so they select the complete risk list. */
export function selectMutants(
  mutants: readonly Mutant[],
  changed: readonly string[],
): readonly Mutant[] {
  const wholeSuite = changed.some((file) =>
    /(?:\.test\.tsx?$|\/testing\.tsx?$|^scripts\/|(?:^|\/)vite\.config\.ts$|(?:^|\/)package\.json$|^pnpm-(?:lock|workspace)\.yaml$)/.test(
      file,
    ),
  )
  if (wholeSuite) {
    return mutants
  }
  const files = new Set(changed)
  return mutants.filter((mutant) => files.has(mutant.file))
}

function changedMutants(reference: string | undefined): readonly Mutant[] {
  const git = gitAt(ROOT)
  const baseline = reference ?? git(['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*'])
  if (baseline === undefined) {
    console.error('No reachable release tag; checking every mutant.')
    return MUTANTS
  }
  const commit = git(['rev-parse', '--verify', '--end-of-options', `${baseline}^{commit}`])
  if (commit === undefined) {
    throw new Error(`No commit for mutation baseline ${baseline}`)
  }
  const changed = git(['diff', '--name-only', '-z', commit, '--'])
  const added = git(['ls-files', '--others', '--exclude-standard', '-z'])
  if (changed === undefined || added === undefined) {
    throw new Error('Could not determine changed files; no mutation check was run.')
  }
  return selectMutants(MUTANTS, `${changed}\0${added}`.split('\0').filter(Boolean))
}

function requestedMutants(): readonly Mutant[] {
  const [filter, reference, extra] = process.argv.slice(2)
  if (extra !== undefined || (filter !== '--changed' && reference !== undefined)) {
    throw new Error('Usage: pnpm run mutation [name-filter | --changed [ref]]')
  }
  const mutants =
    filter === '--changed'
      ? changedMutants(reference)
      : MUTANTS.filter((mutant) => filter === undefined || mutant.name.includes(filter))
  if (mutants.length === 0) {
    if (filter !== '--changed') {
      throw new Error(`No mutants match ${filter}`)
    }
    console.error('No changed mutation targets; the full sweep remains a separate check.')
    return []
  }

  return mutants
}

function main() {
  const mutants = requestedMutants()
  if (mutants.length === 0) {
    return
  }
  const copy = copyRepository()
  const gaps: string[] = []
  try {
    if (runTests(copy).kind !== 'survived') {
      throw new Error('The tests fail with no mutant applied, so a kill would mean nothing.')
    }
    for (const mutant of mutants) {
      const path = join(copy, mutant.file)
      const source = readFileSync(path, 'utf8')
      if (!appliesTo(mutant, source)) {
        gaps.push(`stale: ${mutant.name}`)
        continue
      }
      writeFileSync(
        path,
        source.replace(mutant.find, () => mutant.replace),
      )
      const verdict = testMutation(mutant.file, (directory) => runTests(copy, directory))
      writeFileSync(path, source)
      const gap = gapIn(mutant, verdict)
      if (gap !== undefined) {
        gaps.push(gap)
      }
      const by = verdict.kind === 'killed' ? `  <- ${verdict.by}` : ''
      console.error(`${verdict.kind.padEnd(12)} ${mutant.name}${by}`)
    }
  } finally {
    removeCopy(copy)
  }
  console.error(`\n${mutants.length} mutants, ${gaps.length} needing attention`)
  for (const gap of gaps) {
    console.error(`  ${gap}`)
  }
  process.exitCode = gaps.length === 0 ? 0 : 1
}

if (import.meta.main) {
  main()
}
