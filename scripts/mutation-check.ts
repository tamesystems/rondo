import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { MUTANTS } from './mutants.ts'
import {
  copyWorkspaceForMutants,
  listChangedFiles,
  readRun,
  removeWorkspaceCopy,
  runVitestTargetsSync,
  type Verdict,
} from './mutation-runner.ts'

// One deliberate break at a time, in a throwaway copy, with a passing whole-suite baseline. A
// mutant no test catches is a gap unless it's triaged as equivalent. See docs/TESTING.md.

export { readRun, type Verdict }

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

export function appliesTo(mutant: Mutant, source: string): boolean {
  // Exactly once, so a mutant can't land on a look-alike line elsewhere in the file.
  return source.split(mutant.find).length === 2
}

function runTests(copy: string, target?: string, thorough = false): Verdict {
  const targets = target === undefined ? [] : [target]
  const verdict = runVitestTargetsSync(copy, targets, {
    timeoutMs: thorough ? 600_000 : 180_000,
    singleWorker: false,
    bail: !thorough,
  })
  if (verdict.kind === 'inconclusive' && verdict.reason === 'exit 1 with no failing test named') {
    // Multi-worker `--bail 1` can drop the failing test report; retry serially for a named verdict.
    return runVitestTargetsSync(copy, targets, {
      timeoutMs: 180_000,
      singleWorker: true,
    })
  }
  return verdict
}

/** The test file that named a kill, so the kill can be repeated on its own. */
export function killingFile(by: string): string | undefined {
  return /(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\b/.exec(by)?.[1]
}

function describeVerdict(verdict: Verdict): string {
  switch (verdict.kind) {
    case 'killed':
    case 'crashed':
      return `${verdict.kind} by ${verdict.by}`
    case 'inconclusive':
      return `inconclusive: ${verdict.reason}`
    case 'survived':
      return 'survived'
  }
}

/**
 * A kill counts only if the killing test file kills the mutant again on its own: an unrelated
 * test failing intermittently under mutation load is not evidence (it would hide a survivor).
 */
type Run = (target?: string, thorough?: boolean) => Verdict

function confirmKill(verdict: Verdict, run: Run): Verdict {
  if (verdict.kind !== 'killed') {
    return verdict
  }
  // Any one killing test that repeats the kill alone confirms it: one test may kill only
  // intermittently while another kills reliably.
  for (const by of [verdict.by, ...(verdict.others ?? [])]) {
    const file = killingFile(by)
    // Unbailed, so a crash elsewhere in the same file cannot hide the kill being confirmed.
    if (file === undefined || run(file, true).kind === 'killed') {
      return { kind: 'killed', by }
    }
  }
  return { kind: 'inconclusive', reason: `kill by ${verdict.by} did not reproduce` }
}

/**
 * A confirmed local kill is enough evidence. Anything else gets the whole suite, and a survivor,
 * crash or unconfirmed kill there gets one more whole-suite run, without --bail, before it can fail
 * the gate: the first failing test can be a crash elsewhere (intermittent or not) that hides an
 * assertion kill. Runs that disagree
 * without a confirmed kill are inconclusive, never quietly passed.
 */
export function testMutation(file: string, run: Run): Verdict {
  const local = confirmKill(run(dirname(file)), run)
  if (local.kind === 'killed') {
    return local
  }
  const first = confirmKill(run(), run)
  if (first.kind === 'killed') {
    return first
  }
  const second = confirmKill(run(undefined, true), run)
  if (second.kind === 'killed') {
    return second
  }
  // The same kind twice agrees, even when a different test crashes first: keep the first run's
  // verdict, whose crash detail a mutant's `crashes` triage was written against.
  // A rerun that times out or names no test is no evidence either way: the first verdict stands.
  if (first.kind === second.kind || second.kind === 'inconclusive') {
    return first
  }
  return {
    kind: 'inconclusive',
    reason: `whole-suite runs disagree: ${describeVerdict(first)}, then ${describeVerdict(second)}`,
  }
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
  const files = listChangedFiles(ROOT, reference)
  if (files === undefined) {
    console.error('No reachable release tag; checking every mutant.')
    return MUTANTS
  }
  return selectMutants(MUTANTS, files)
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

/**
 * The unmutated suite must pass, or a kill means nothing. One failure is retried and reported as
 * flaky, named, so it gets fixed rather than silently absorbed; two in a row stop the run.
 */
export function checkBaseline(
  run: () => Verdict,
  warn: (line: string) => void = (line) => {
    process.stderr.write(line)
  },
): void {
  const first = run()
  if (first.kind === 'survived') {
    return
  }
  const second = run()
  if (second.kind !== 'survived') {
    throw new Error(
      `The tests fail with no mutant applied (${describeVerdict(second)}), so a kill would mean nothing.`,
    )
  }
  warn(`[flaky] the unmutated suite failed once, then passed: ${describeVerdict(first)}\n`)
}

function main() {
  const mutants = requestedMutants()
  if (mutants.length === 0) {
    return
  }
  const copy = copyWorkspaceForMutants(ROOT, 'e1-pages-mutants-')
  const gaps: string[] = []
  try {
    checkBaseline(() => runTests(copy))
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
      const verdict = testMutation(mutant.file, (target, thorough) =>
        runTests(copy, target, thorough),
      )
      writeFileSync(path, source)
      const gap = gapIn(mutant, verdict)
      if (gap !== undefined) {
        gaps.push(gap)
      }
      const by = verdict.kind === 'killed' ? `  <- ${verdict.by}` : ''
      console.error(`${verdict.kind.padEnd(12)} ${mutant.name}${by}`)
    }
  } finally {
    removeWorkspaceCopy(ROOT, copy)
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
