import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { runHygiene, type HygieneRule } from './delegate-hygiene.ts'
import { git } from './line-state.ts'
import { changedFiles, classifyChange, readPolicy, type Tier } from './risk-tier.ts'

// Judges our checks by what actually broke, not by what review said. The ground truth is the set
// of commits that caused real defects:
//   - curated cases in docs/verifiability/outcome-cases.jsonl (escapes traced by hand), and
//   - commits found by tracing every product `fix(...)` commit back, with git blame, to the
//     commits that wrote the lines it removed or changed (the SZZ method).
// Every commit in history is then replayed through the hygiene rules and the risk tier. The
// report gives recall (causing commits flagged or routed to the user) and, per rule, how often it
// fires on commits that caused nothing, which is the noise that makes allowances a chore.
//
//   pnpm run outcome-eval        writes .verifiability-cache/outcome-eval.json

/** Fix scopes that repair tooling or tests rather than the product; they are not defects shipped. */
const NON_PRODUCT_SCOPES =
  /^fix\((?:test|tests|mutation|verifiability|contracts|release|ecosystem|ci)\)/

export interface OutcomeCase {
  readonly commit: string
  readonly defect: string
  readonly source: 'curated' | 'szz'
}

export interface CommitReplay {
  readonly commit: string
  readonly rules: readonly HygieneRule[]
  readonly tier: Tier
  readonly groups?: readonly string[] | undefined
}

export interface RuleScore {
  readonly rule: string
  readonly flagged: number
  readonly onCausing: number
}

export interface OutcomeReport {
  readonly commits: number
  readonly causing: number
  readonly caughtByHygiene: number
  readonly routedToUser: number
  readonly routedToReview: number
  readonly caughtByEither: number
  readonly userShare: number
  readonly reviewShare: number
  readonly rules: readonly RuleScore[]
  readonly groups: readonly RuleScore[]
  readonly missed: readonly OutcomeCase[]
}

/** Old-side line ranges a unified diff (-U0) removes or changes, per hunk. */
export function removedRanges(diff: string): readonly (readonly [number, number])[] {
  return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gm)]
    .map((match) => [Number(match[1]), Number(match[2] ?? '1')] as const)
    .filter(([, count]) => count > 0)
    .map(([start, count]) => [start, start + count - 1] as const)
}

export function scoreOutcomes(
  replays: readonly CommitReplay[],
  cases: readonly OutcomeCase[],
): OutcomeReport {
  const causing = new Set(cases.map((entry) => entry.commit))
  const byCommit = new Map(replays.map((replay) => [replay.commit, replay]))
  const caught = (test: (replay: CommitReplay) => boolean): number =>
    [...causing].filter((commit) => {
      const replay = byCommit.get(commit)
      return replay !== undefined && test(replay)
    }).length
  const score = (keys: (replay: CommitReplay) => readonly string[]): RuleScore[] => {
    const counts = new Map<string, { flagged: number; onCausing: number }>()
    for (const replay of replays) {
      for (const key of new Set(keys(replay))) {
        const count = counts.get(key) ?? { flagged: 0, onCausing: 0 }
        counts.set(key, {
          flagged: count.flagged + 1,
          onCausing: count.onCausing + (causing.has(replay.commit) ? 1 : 0),
        })
      }
    }
    return [...counts]
      .map(([rule, count]) => ({ rule, ...count }))
      .sort((a, b) => b.flagged - a.flagged)
  }
  const flaggedOrHuman = (replay: CommitReplay): boolean =>
    replay.rules.length > 0 || replay.tier !== 'auto'
  const share = (tier: Tier): number =>
    replays.length === 0
      ? 0
      : replays.filter((replay) => replay.tier === tier).length / replays.length
  return {
    commits: replays.length,
    causing: [...causing].filter((commit) => byCommit.has(commit)).length,
    caughtByHygiene: caught((replay) => replay.rules.length > 0),
    routedToUser: caught((replay) => replay.tier === 'user'),
    routedToReview: caught((replay) => replay.tier === 'review'),
    caughtByEither: caught(flaggedOrHuman),
    userShare: share('user'),
    reviewShare: share('review'),
    rules: score((replay) => replay.rules),
    groups: score((replay) => replay.groups ?? []),
    missed: cases.filter((entry) => {
      const replay = byCommit.get(entry.commit)
      return replay !== undefined && !flaggedOrHuman(replay)
    }),
  }
}

export function formatOutcomeReport(report: OutcomeReport): string {
  const pct = (part: number, whole: number): string =>
    whole === 0 ? '-' : `${Math.round((part / whole) * 100)}%`
  const table = (title: string, scores: readonly RuleScore[]): string[] => [
    `${title.padEnd(44)} fired  on causing  precision`,
    ...scores.map(
      (entry) =>
        `${entry.rule.slice(0, 44).padEnd(44)} ${String(entry.flagged).padStart(5)}  ${String(entry.onCausing).padStart(10)}  ${pct(entry.onCausing, entry.flagged).padStart(9)}`,
    ),
  ]
  const lines = [
    `Replayed ${report.commits} commits; ${report.causing} caused a defect that was later fixed (base rate ${pct(report.causing, report.commits)}; a useful check beats it).`,
    `Causing commits flagged by hygiene: ${report.caughtByHygiene} (${pct(report.caughtByHygiene, report.causing)})`,
    `Causing commits routed by risk tier: to the user ${report.routedToUser} (${pct(report.routedToUser, report.causing)}), to orchestrator review ${report.routedToReview} (${pct(report.routedToReview, report.causing)})`,
    `Caught by a rule or a tier: ${report.caughtByEither} (${pct(report.caughtByEither, report.causing)})`,
    `Load: ${pct(report.userShare, 1)} of all commits ask the user; ${pct(report.reviewShare, 1)} need orchestrator review; the rest merge on the gate.`,
    '',
    ...table('Hygiene rule', report.rules),
    '',
    ...table('Risk-policy area (routes to review or user)', report.groups),
    '',
    `Missed (${report.missed.length}): neither a rule nor the tier would have stopped these.`,
    ...report.missed.map(
      (entry) => `  ${entry.commit.slice(0, 9)} [${entry.source}] ${entry.defect}`,
    ),
  ]
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------
// Git plumbing

function lines(text: string | undefined): string[] {
  return (text ?? '').split('\n').filter((line) => line !== '')
}

function isProductFix(subject: string): boolean {
  return subject.startsWith('fix(') && !NON_PRODUCT_SCOPES.test(subject)
}

function blameCommits(
  root: string,
  fix: string,
  file: string,
  range: readonly [number, number],
): string[] {
  const out = git(root, [
    'blame',
    '--porcelain',
    '-L',
    `${range[0]},${range[1]}`,
    `${fix}^`,
    '--',
    file,
  ])
  return lines(out)
    .filter((line) => /^[0-9a-f]{40} \d+ \d+/.test(line))
    .map((line) => line.slice(0, 40))
}

/** SZZ: the commits that wrote the production lines each product fix removed or changed. */
export function traceFixes(
  root: string,
  commits: readonly string[],
  rootCommit: string,
): OutcomeCase[] {
  const cases = new Map<string, OutcomeCase>()
  for (const fix of commits) {
    const subject = git(root, ['log', '-1', '--format=%s', fix])?.trim() ?? ''
    if (!isProductFix(subject)) {
      continue
    }
    const files = lines(
      git(root, ['diff', '--name-only', `${fix}^`, fix, '--', 'apps', 'packages']),
    ).filter((file) => /\.(?:ts|tsx)$/.test(file) && !/\.test\.|\/testing\./.test(file))
    for (const file of files) {
      const diff = git(root, ['diff', '-U0', `${fix}^`, fix, '--', file]) ?? ''
      for (const range of removedRanges(diff)) {
        for (const cause of blameCommits(root, fix, file, range)) {
          if (cause !== rootCommit && cause !== fix && !cases.has(cause)) {
            cases.set(cause, {
              commit: cause,
              defect: `fixed by ${fix.slice(0, 9)} ${subject}`,
              source: 'szz',
            })
          }
        }
      }
    }
  }
  return [...cases.values()]
}

function readCuratedCases(root: string): OutcomeCase[] {
  const text = readFileSync(join(root, 'docs', 'verifiability', 'outcome-cases.jsonl'), 'utf8')
  return lines(text).map((line) => {
    const raw = JSON.parse(line) as { commit: string; defect: string }
    const commit =
      git(root, ['rev-parse', '--verify', `${raw.commit}^{commit}`])?.trim() ?? raw.commit
    return { commit, defect: raw.defect, source: 'curated' }
  })
}

function replayCommit(
  root: string,
  commit: string,
  policy: ReturnType<typeof readPolicy>,
): CommitReplay {
  const report = runHygiene(root, `${commit}^`, { allowances: [], headRef: commit })
  const decision = classifyChange(policy, changedFiles(root, `${commit}^`, commit), [])
  return {
    commit,
    rules: report.blocking.map((finding) => finding.rule),
    tier: decision.tier,
    groups: decision.groups,
  }
}

if (import.meta.main) {
  const root = resolve('.')
  const all = lines(git(root, ['rev-list', '--first-parent', '--reverse', 'main']))
  const rootCommit = all[0] ?? ''
  const commits = all.slice(1)
  const policy = readPolicy(root)
  const curated = readCuratedCases(root)
  const traced = traceFixes(root, commits, rootCommit).filter(
    (entry) => !curated.some((known) => known.commit === entry.commit),
  )
  const replays = commits.map((commit) => replayCommit(root, commit, policy))
  const report = scoreOutcomes(replays, [...curated, ...traced])
  mkdirSync(join(root, '.verifiability-cache'), { recursive: true })
  writeFileSync(
    join(root, '.verifiability-cache', 'outcome-eval.json'),
    `${JSON.stringify({ at: new Date().toISOString(), head: all.at(-1), ...report }, null, 2)}\n`,
  )
  process.stdout.write(`${formatOutcomeReport(report)}\n`)
}
