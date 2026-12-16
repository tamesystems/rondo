import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { git, pendingLedgerPath } from './line-state.ts'

// The defect ledger (docs/verifiability/defect-ledger.jsonl): one line per delegated result or
// process defect. Append a line whenever a delegated result is accepted, sent back or reverted,
// and whenever a defect is found on main. When review catches the same cause twice, turn it into a
// rule in scripts/delegate-hygiene.ts so the gate catches it next time.
//
//   pnpm run defects                 validates the ledger (and pending entries) and prints rates
//   pnpm run defects -- --flush      moves entries made by the andon and reset tools into the
//                                    committed ledger, ready to commit

export const RESULTS = [
  'accepted',
  'sent-back',
  'reset',
  'reverted',
  'defect',
  'found-on-main',
] as const
export const CAUGHT_BY = [
  'gate',
  'review',
  'user',
  'design-review',
  'later-slice',
  'post-merge',
] as const
export const CAUSES = [
  'background-job',
  'brief-error',
  'environment',
  'flaky-test',
  'guard-weakened',
  'legacy-kept',
  'lint',
  'merge-order',
  'not-in-gate',
  'orchestrator-error',
  'overclaimed-evidence',
  'product-bug',
  'regression',
  'scope-creep',
  'silent-fallback',
  'spec-misread',
  'test-hook',
  'untestable-test',
  'untested-branch',
  'weak-mutation-score',
] as const

export interface LedgerEntry {
  readonly date: string
  readonly task: string
  readonly result: (typeof RESULTS)[number]
  readonly rounds: number
  readonly causes: readonly (typeof CAUSES)[number][]
  readonly caughtBy: (typeof CAUGHT_BY)[number] | null
  readonly note: string
}

function oneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

function fieldProblems(raw: Record<string, unknown>): string[] {
  const checks: readonly (readonly [boolean, string])[] = [
    [
      typeof raw['date'] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw['date']),
      'date must be YYYY-MM-DD',
    ],
    [typeof raw['task'] === 'string' && raw['task'] !== '', 'task is required'],
    [oneOf(RESULTS, raw['result']), `result must be one of ${RESULTS.join(', ')}`],
    [
      typeof raw['rounds'] === 'number' && Number.isInteger(raw['rounds']) && raw['rounds'] >= 0,
      'rounds must be a non-negative integer',
    ],
    [typeof raw['note'] === 'string', 'note must be a string'],
  ]
  return checks.filter(([ok]) => !ok).map(([, problem]) => problem)
}

function causeProblems(raw: Record<string, unknown>): string[] {
  const problems: string[] = []
  const causes = raw['causes']
  if (!Array.isArray(causes) || !causes.every((cause) => oneOf(CAUSES, cause))) {
    problems.push(`causes must be a list from ${CAUSES.join(', ')}`)
  }
  if (raw['caughtBy'] !== null && !oneOf(CAUGHT_BY, raw['caughtBy'])) {
    problems.push(`caughtBy must be null or one of ${CAUGHT_BY.join(', ')}`)
  }
  if (Array.isArray(causes) && causes.length > 0 && raw['caughtBy'] === null) {
    problems.push('an entry with causes needs caughtBy')
  }
  return problems
}

function entryProblems(raw: Record<string, unknown>): string[] {
  return [...fieldProblems(raw), ...causeProblems(raw)]
}

export function parseLedger(text: string): readonly LedgerEntry[] {
  return text
    .split('\n')
    .map((line, index) => ({ line: line.trim(), number: index + 1 }))
    .filter(({ line }) => line !== '')
    .map(({ line, number }) => {
      const raw: unknown = JSON.parse(line)
      const problems =
        typeof raw === 'object' && raw !== null && !Array.isArray(raw)
          ? entryProblems(raw as Record<string, unknown>)
          : ['not an object']
      if (problems.length > 0) {
        throw new Error(`defect-ledger.jsonl line ${number}: ${problems.join('; ')}`)
      }
      return raw as LedgerEntry
    })
}

export interface LedgerSummary {
  readonly delegated: number
  readonly firstPass: number
  readonly sendBackRounds: number
  readonly caughtBy: Readonly<Record<string, number>>
  readonly causes: readonly (readonly [string, number])[]
  /** Defects that reached main (found there or reverted off it): the outcome that matters. */
  readonly escapes: number
  readonly since: string
}

function tally(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return counts
}

export function summarize(entries: readonly LedgerEntry[]): LedgerSummary {
  const delegated = entries.filter((entry) =>
    ['accepted', 'sent-back', 'reset', 'reverted'].includes(entry.result),
  )
  const withCauses = entries.filter((entry) => entry.causes.length > 0)
  return {
    delegated: delegated.length,
    firstPass: delegated.filter((entry) => entry.result === 'accepted' && entry.rounds === 0)
      .length,
    sendBackRounds: delegated.reduce((total, entry) => total + entry.rounds, 0),
    caughtBy: Object.fromEntries(tally(withCauses.map((entry) => entry.caughtBy ?? 'unknown'))),
    causes: [...tally(withCauses.flatMap((entry) => entry.causes))].sort((a, b) => b[1] - a[1]),
    escapes: entries.filter((entry) => ['found-on-main', 'reverted'].includes(entry.result)).length,
    since: entries.map((entry) => entry.date).sort()[0] ?? '',
  }
}

/** Escapes per 1,000 commits merged to main since the ledger began. */
export function escapeRate(summary: LedgerSummary, mergedCommits: number): number {
  return mergedCommits === 0 ? 0 : (summary.escapes / mergedCommits) * 1000
}

export function formatSummary(summary: LedgerSummary, mergedCommits?: number): string {
  const pct = (part: number, whole: number): string =>
    whole === 0 ? '-' : `${Math.round((part / whole) * 100)}%`
  const caught = Object.values(summary.caughtBy).reduce((total, count) => total + count, 0)
  return [
    `Delegated results: ${summary.delegated}; accepted on first review: ${summary.firstPass} (${pct(summary.firstPass, summary.delegated)}); send-back rounds: ${summary.sendBackRounds}`,
    `Defects caught by: ${Object.entries(summary.caughtBy)
      .map(([by, count]) => `${by} ${count} (${pct(count, caught)})`)
      .join(', ')}`,
    `Goal: most defects caught by the gate, not by review or the user.`,
    ...(mergedCommits === undefined
      ? []
      : [
          `Escapes to main: ${summary.escapes} in ${mergedCommits} merged commits since ${summary.since} (${escapeRate(summary, mergedCommits).toFixed(1)} per 1,000; the outcome to drive down).`,
        ]),
    `Causes: ${summary.causes.map(([cause, count]) => `${cause} ${count}`).join(', ')}`,
  ].join('\n')
}

export function mergedCommitsSince(root: string, since: string): number {
  const count = git(root, [
    'rev-list',
    '--count',
    '--first-parent',
    `--since=${since} 00:00`,
    'main',
  ])
  return Number(count?.trim() ?? '0')
}

function readPending(root: string): string {
  const path = pendingLedgerPath(root)
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '..')
  const ledgerPath = join(root, 'docs', 'verifiability', 'defect-ledger.jsonl')
  const committed = readFileSync(ledgerPath, 'utf8')
  const pending = readPending(root)
  const pendingEntries = parseLedger(pending)
  if (process.argv.includes('--flush')) {
    appendFileSync(ledgerPath, pending)
    writeFileSync(pendingLedgerPath(root), '')
    process.stdout.write(
      `Moved ${pendingEntries.length} pending entries into ${ledgerPath}; commit it.\n`,
    )
  }
  const entries = [...parseLedger(committed), ...pendingEntries]
  const summary = summarize(entries)
  process.stdout.write(`${formatSummary(summary, mergedCommitsSince(root, summary.since))}\n`)
  if (pendingEntries.length > 0 && !process.argv.includes('--flush')) {
    process.stdout.write(
      `(${pendingEntries.length} pending entries not yet committed; run with --flush.)\n`,
    )
  }
}
