import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { MUTANTS } from './mutants.ts'
import {
  copyWorkspaceForMutants,
  listChangedFilesWithStatus,
  readRun,
  removeWorkspaceCopy,
  runVitestTargetsSync,
  type Verdict,
} from './mutation-runner.ts'
import {
  createSafetyMutantHasher,
  extractKnownKillers,
  loadSafetyMutantCache,
  saveSafetyMutantCache,
  workspacePackageOf,
  type SafetyMutantCache,
} from './safety-mutant-cache.ts'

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
  const wholeSuite = target === undefined
  const verdict = runVitestTargetsSync(copy, targets, {
    timeoutMs: thorough || wholeSuite ? 600_000 : 180_000,
    singleWorker: false,
    bail: !thorough,
  })
  if (verdict.kind === 'inconclusive' && verdict.reason === 'exit 1 with no failing test named') {
    // Multi-worker `--bail 1` can drop the failing test report; retry serially for a named verdict.
    return runVitestTargetsSync(copy, targets, {
      timeoutMs: wholeSuite ? 600_000 : 180_000,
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

const confirmedCrashVerdicts = new WeakSet<Verdict>()

function matchesExpectedCrash(
  verdict: Verdict,
  expectedCrash: string | undefined,
): verdict is Extract<Verdict, { readonly kind: 'crashed' }> {
  return (
    verdict.kind === 'crashed' &&
    expectedCrash !== undefined &&
    expectedCrash.trim().length > 0 &&
    verdict.detail.includes(expectedCrash)
  )
}

function isConfirmedVerdict(
  verdict: Verdict,
  expectedCrash: string | undefined,
): verdict is Extract<Verdict, { readonly kind: 'killed' | 'crashed' }> {
  return (
    verdict.kind === 'killed' ||
    (matchesExpectedCrash(verdict, expectedCrash) && confirmedCrashVerdicts.has(verdict))
  )
}

function confirmExpectedCrash(
  verdict: Verdict,
  run: Run,
  expectedCrash: string | undefined,
): Verdict {
  if (!matchesExpectedCrash(verdict, expectedCrash)) {
    return verdict
  }
  const file = killingFile(verdict.by)
  if (file === undefined) {
    return {
      kind: 'inconclusive',
      reason: `expected crash "${verdict.by}" did not name a witness test file`,
    }
  }
  const repeated = run(file, true)
  if (repeated.kind === 'killed' && killingFile(repeated.by) === file) {
    return { kind: 'killed', by: repeated.by }
  }
  if (
    matchesExpectedCrash(repeated, expectedCrash) &&
    repeated.by === verdict.by &&
    killingFile(repeated.by) === file
  ) {
    const confirmed: Verdict = { ...repeated }
    confirmedCrashVerdicts.add(confirmed)
    return confirmed
  }
  return { kind: 'inconclusive', reason: `expected crash by ${verdict.by} did not reproduce` }
}

function confirmScoped(raw: Verdict, run: Run, expectedCrash: string | undefined): Verdict {
  return raw.kind === 'killed'
    ? confirmKill(raw, run)
    : confirmExpectedCrash(raw, run, expectedCrash)
}

/**
 * A confirmed kill (or confirmed expected-crash invariant) by the preferred killer or local
 * directory is enough evidence. Anything else gets the whole suite, and a survivor, unexpected
 * crash, or unconfirmed kill there gets one more whole-suite run, without --bail, before it can
 * fail the gate: the first failing test can be a crash elsewhere (intermittent or not) that hides
 * an assertion kill. Runs that disagree without a confirmed kill are inconclusive, never quietly
 * passed.
 */
export function testMutation(
  file: string,
  run: Run,
  preferredKillerFile?: string,
  expectedCrash?: string,
): Verdict {
  if (preferredKillerFile !== undefined) {
    const preferred = confirmScoped(run(preferredKillerFile, true), run, expectedCrash)
    if (isConfirmedVerdict(preferred, expectedCrash)) {
      return preferred
    }
  }
  const local = confirmScoped(run(dirname(file)), run, expectedCrash)
  if (isConfirmedVerdict(local, expectedCrash)) {
    return local
  }
  const first = confirmScoped(run(), run, expectedCrash)
  if (isConfirmedVerdict(first, expectedCrash)) {
    return first
  }
  const second = confirmScoped(run(undefined, true), run, expectedCrash)
  if (isConfirmedVerdict(second, expectedCrash)) {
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
    case 'crashed': {
      const { by, detail } = verdict
      return isConfirmedVerdict(verdict, mutant.crashes)
        ? undefined
        : `crashed (${by}, ${detail}): ${mutant.name}`
    }
  }
}

export interface SelectMutantsOptions {
  /** Repo-relative paths newly added in this diff (cannot weaken existing assertions). */
  readonly addedFiles?: ReadonlySet<string> | undefined
  /** Recorded killing test file per mutant name, used to scope edits to existing tests. */
  readonly knownKillers?: ReadonlyMap<string, string> | undefined
}

const WHOLE_SUITE_TRIGGER_RE =
  /(?:\/testing\.tsx?$|^scripts\/|(?:^|\/)vite\.config\.ts$|(?:^|\/)package\.json$|^pnpm-(?:lock|workspace)\.yaml$)/
const TEST_FILE_TRIGGER_RE = /\.test\.tsx?$/

/**
 * Selects safety mutants impacted by a diff:
 * - Harness/config edits select the full list.
 * - Newly added test files cannot weaken existing assertions and select 0 extra mutants.
 * - Modified or deleted existing test files select mutants in the same package, mutants whose
 *   recorded killer is that test file, and (conservatively) any mutant without a recorded killer.
 * - Production source edits select mutants targeting those files.
 */
export function selectMutants(
  mutants: readonly Mutant[],
  changed: readonly string[],
  options: SelectMutantsOptions = {},
): readonly Mutant[] {
  if (changed.some((file) => WHOLE_SUITE_TRIGGER_RE.test(file))) {
    return mutants
  }
  const addedFiles = options.addedFiles
  const knownKillers = options.knownKillers
  const changedSourceFiles = new Set<string>()
  const editedTestFiles = new Set<string>()
  const editedTestPackages = new Set<string>()

  for (const file of changed) {
    if (TEST_FILE_TRIGGER_RE.test(file)) {
      if (addedFiles?.has(file) === true) {
        continue
      }
      editedTestFiles.add(file)
      editedTestPackages.add(workspacePackageOf(file))
    } else {
      changedSourceFiles.add(file)
    }
  }

  return mutants.filter((mutant) => {
    if (changedSourceFiles.has(mutant.file)) {
      return true
    }
    if (editedTestFiles.size === 0) {
      return false
    }
    const killer = knownKillers?.get(mutant.name)
    if (killer === undefined) {
      return true
    }
    return editedTestFiles.has(killer) || editedTestPackages.has(workspacePackageOf(mutant.file))
  })
}

function changedMutants(
  reference: string | undefined,
  knownKillers: ReadonlyMap<string, string>,
): readonly Mutant[] {
  const entries = listChangedFilesWithStatus(ROOT, reference)
  if (entries === undefined) {
    console.error('No reachable release tag; checking every mutant.')
    return MUTANTS
  }
  const files = entries.map((entry) => entry.path)
  const addedFiles = new Set(
    entries.filter((entry) => entry.status === 'added').map((entry) => entry.path),
  )
  return selectMutants(MUTANTS, files, { addedFiles, knownKillers })
}

interface ParsedMutationArgs {
  readonly mode: 'changed' | 'full'
  readonly filterOrRef: string | undefined
  readonly useCache: boolean
}

function parseMutationArgs(argv: readonly string[]): ParsedMutationArgs {
  const noCache = argv.includes('--no-cache')
  const positional = argv.filter((arg) => arg !== '--no-cache')
  const [first, second, extra] = positional
  if (extra !== undefined || (first !== '--changed' && second !== undefined)) {
    throw new Error('Usage: pnpm run mutation [name-filter | --changed [ref]] [--no-cache]')
  }
  if (first === '--changed') {
    return { mode: 'changed', filterOrRef: second, useCache: !noCache }
  }
  // Full sweeps always run fresh (and refresh the cache) so scheduled CI is never cached.
  return { mode: 'full', filterOrRef: first, useCache: false }
}

function requestedMutants(
  parsed: ParsedMutationArgs,
  knownKillers: ReadonlyMap<string, string>,
): readonly Mutant[] {
  const mutants =
    parsed.mode === 'changed'
      ? changedMutants(parsed.filterOrRef, knownKillers)
      : MUTANTS.filter(
          (mutant) => parsed.filterOrRef === undefined || mutant.name.includes(parsed.filterOrRef),
        )
  if (mutants.length === 0) {
    if (parsed.mode !== 'changed') {
      throw new Error(`No mutants match ${parsed.filterOrRef}`)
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

function tryReadCachedKill(
  mutant: Mutant,
  cache: SafetyMutantCache,
  hasher: ReturnType<typeof createSafetyMutantHasher>,
): { readonly by: string; readonly killerFile: string } | undefined {
  if (mutant.equivalent !== undefined) {
    return undefined
  }
  const entry = cache.entries[mutant.name]
  if (entry === undefined) {
    return undefined
  }
  const expectedHash = hasher.computeInputHash(mutant, entry.killerFile)
  if (expectedHash === undefined || expectedHash !== entry.inputHash) {
    return undefined
  }
  return { by: entry.by, killerFile: entry.killerFile }
}

function partitionMutantsForExecution(
  mutants: readonly Mutant[],
  useCache: boolean,
  cache: SafetyMutantCache,
  hasher: ReturnType<typeof createSafetyMutantHasher>,
): {
  readonly toExecute: readonly Mutant[]
  readonly gaps: string[]
  readonly cachedCount: number
} {
  const gaps: string[] = []
  const toExecute: Mutant[] = []
  let cachedCount = 0

  for (const mutant of mutants) {
    const source = readFileSync(join(ROOT, mutant.file), 'utf8')
    if (!appliesTo(mutant, source)) {
      gaps.push(`stale: ${mutant.name}`)
      continue
    }
    const hit = useCache ? tryReadCachedKill(mutant, cache, hasher) : undefined
    if (hit !== undefined) {
      cachedCount += 1
      console.error(`${'cached'.padEnd(12)} ${mutant.name}  <- ${hit.by}`)
      continue
    }
    toExecute.push(mutant)
  }
  return { toExecute, gaps, cachedCount }
}

export function recordKilledInCache(
  mutant: Mutant,
  verdict: Verdict,
  cache: SafetyMutantCache,
  hasher: ReturnType<typeof createSafetyMutantHasher>,
): boolean {
  if (mutant.equivalent !== undefined || !isConfirmedVerdict(verdict, mutant.crashes)) {
    return false
  }
  const killer = killingFile(verdict.by)
  if (killer === undefined) {
    return false
  }
  const inputHash = hasher.computeInputHash(mutant, killer)
  if (inputHash === undefined) {
    return false
  }
  cache.entries[mutant.name] = { inputHash, by: verdict.by, killerFile: killer }
  return true
}

function directSiblingTest(copy: string, file: string): string | undefined {
  const stem = file.replace(/\.[cm]?[jt]sx?$/, '')
  for (const ext of ['.test.ts', '.test.tsx']) {
    const candidate = `${stem}${ext}`
    if (existsSync(join(copy, candidate))) {
      return candidate
    }
  }
  return undefined
}

function resolvePreferredKiller(
  copy: string,
  mutant: Mutant,
  cache: SafetyMutantCache,
): string | undefined {
  const sibling = directSiblingTest(copy, mutant.file)
  if (sibling !== undefined) {
    return sibling
  }
  const cached = cache.entries[mutant.name]?.killerFile
  return cached !== undefined && existsSync(join(copy, cached)) ? cached : undefined
}

function executeUncachedMutants(
  toExecute: readonly Mutant[],
  mode: ParsedMutationArgs['mode'],
  cache: SafetyMutantCache,
  hasher: ReturnType<typeof createSafetyMutantHasher>,
  gaps: string[],
): boolean {
  if (toExecute.length === 0) {
    return false
  }
  const copy = copyWorkspaceForMutants(ROOT, 'e1-pages-mutants-')
  const verifiedBaselines = new Set<string>()
  const ensureBaseline = (scope: string | undefined): void => {
    const key = scope ?? '__WHOLE_SUITE__'
    if (verifiedBaselines.has(key) || verifiedBaselines.has('__WHOLE_SUITE__')) {
      return
    }
    checkBaseline(() => runTests(copy, scope))
    verifiedBaselines.add(key)
  }
  let cacheDirty = false
  try {
    if (mode === 'full') {
      ensureBaseline(undefined)
    }
    for (const mutant of toExecute) {
      const path = join(copy, mutant.file)
      const source = readFileSync(path, 'utf8')
      const preferredKiller = resolvePreferredKiller(copy, mutant, cache)
      const verdict = testMutation(
        mutant.file,
        (target, thorough) => {
          ensureBaseline(target)
          writeFileSync(
            path,
            source.replace(mutant.find, () => mutant.replace),
          )
          try {
            return runTests(copy, target, thorough)
          } finally {
            writeFileSync(path, source)
          }
        },
        preferredKiller,
        mutant.crashes,
      )
      const gap = gapIn(mutant, verdict)
      if (gap !== undefined) {
        gaps.push(gap)
      } else if (recordKilledInCache(mutant, verdict, cache, hasher)) {
        cacheDirty = true
      }
      const by = verdict.kind === 'killed' ? `  <- ${verdict.by}` : ''
      console.error(`${verdict.kind.padEnd(12)} ${mutant.name}${by}`)
    }
  } finally {
    removeWorkspaceCopy(ROOT, copy)
  }
  return cacheDirty
}

function main() {
  const parsed = parseMutationArgs(process.argv.slice(2))
  const cache = loadSafetyMutantCache(ROOT)
  const mutants = requestedMutants(parsed, extractKnownKillers(cache))
  if (mutants.length === 0) {
    return
  }

  const hasher = createSafetyMutantHasher(ROOT)
  const { toExecute, gaps, cachedCount } = partitionMutantsForExecution(
    mutants,
    parsed.useCache,
    cache,
    hasher,
  )
  const cacheDirty = executeUncachedMutants(toExecute, parsed.mode, cache, hasher, gaps)
  if (cacheDirty) {
    saveSafetyMutantCache(ROOT, cache)
  }

  console.error(
    `\n${mutants.length} mutants (${cachedCount} cached, ${toExecute.length} executed), ${gaps.length} needing attention`,
  )
  for (const gap of gaps) {
    console.error(`  ${gap}`)
  }
  process.exitCode = gaps.length === 0 ? 0 : 1
}

if (import.meta.main) {
  main()
}
