import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { readReceipt } from './delegate-gate.ts'
import { escapeRate, mergedCommitsSince, parseLedger, summarize } from './defect-ledger.ts'
import { git, readLineState, receiptDir } from './line-state.ts'
import type { OutcomeReport } from './outcome-eval.ts'

// The daily line check: one snapshot of how the line is running, compared with yesterday's.
// It reads, it does not gate: run `pnpm run gate:main` in a clean main checkout first so main's
// HEAD has a receipt. Appends the snapshot to <git-common-dir>/delegate-gate/daily.jsonl and
// exits 1 when anything needs a person to look (main red or ungated, line stopped, more escapes,
// lower first-pass or gate-catch share, lower recall, new flakes, a jump in approvals asked of
// the user).
//
//   pnpm run line:daily

export interface DailySnapshot {
  readonly at: string
  readonly head: string
  readonly gate: 'passed' | 'failed' | 'missing'
  readonly andon: boolean
  readonly escapes: number
  readonly escapeRate: number
  readonly firstPassShare: number
  readonly gateCatchShare: number
  readonly recall: number
  readonly userShare: number
  readonly flakes24h: number
}

/** A drop or rise smaller than this is noise, not a trend. */
const TOLERANCE = 0.02

const percent = (value: number): string => `${Math.round(value * 100)}%`

function trendAlerts(previous: DailySnapshot, current: DailySnapshot): string[] {
  const alerts: string[] = []
  if (current.escapes > previous.escapes) {
    alerts.push(
      `${current.escapes - previous.escapes} new defect(s) reached main (escape rate ${current.escapeRate.toFixed(1)} per 1,000, was ${previous.escapeRate.toFixed(1)}).`,
    )
  }
  const falls: readonly (readonly [string, number, number])[] = [
    ['First-pass acceptance', previous.firstPassShare, current.firstPassShare],
    ['Share of defects the gate caught', previous.gateCatchShare, current.gateCatchShare],
    ['Outcome-eval recall', previous.recall, current.recall],
  ]
  for (const [name, before, now] of falls) {
    if (now < before - TOLERANCE) {
      alerts.push(`${name} fell from ${percent(before)} to ${percent(now)}.`)
    }
  }
  if (current.userShare > previous.userShare + 0.1) {
    alerts.push(
      `Merges needing the user's OK rose from ${percent(previous.userShare)} to ${percent(current.userShare)}: check the risk policy is not too broad.`,
    )
  }
  return alerts
}

export function dailyAlerts(previous: DailySnapshot | undefined, current: DailySnapshot): string[] {
  const alerts: string[] = []
  if (current.gate === 'missing') {
    alerts.push(`main ${current.head.slice(0, 7)} has no gate receipt: run pnpm run gate:main.`)
  }
  if (current.gate === 'failed') {
    alerts.push(`main ${current.head.slice(0, 7)} fails the gate.`)
  }
  if (current.andon) {
    alerts.push('The line is stopped (andon pulled): fix main before anything else merges.')
  }
  if (current.flakes24h > 0) {
    alerts.push(`${current.flakes24h} flaky test run(s) in the last 24 hours: quarantine or fix.`)
  }
  return previous === undefined ? alerts : [...alerts, ...trendAlerts(previous, current)]
}

export function formatDaily(current: DailySnapshot, alerts: readonly string[]): string {
  return [
    `Line check ${current.at.slice(0, 10)} at main ${current.head.slice(0, 7)}: gate ${current.gate}, line ${current.andon ? 'STOPPED' : 'running'}.`,
    `Escapes ${current.escapes} (${current.escapeRate.toFixed(1)} per 1,000 merged), first pass ${percent(current.firstPassShare)}, gate catch ${percent(current.gateCatchShare)}, recall ${percent(current.recall)}, user approvals ${percent(current.userShare)}, flakes ${current.flakes24h}.`,
    alerts.length === 0
      ? 'No alerts.'
      : ['Alerts:', ...alerts.map((alert) => `  - ${alert}`)].join('\n'),
  ].join('\n')
}

function readJsonLines<T>(path: string): T[] {
  if (!existsSync(path)) {
    return []
  }
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as T)
}

function flakesSince(root: string, since: number): number {
  return readJsonLines<{ at: string }>(join(receiptDir(root), 'flakes.jsonl')).filter(
    (flake) => Date.parse(flake.at) >= since,
  ).length
}

function runOutcomeEval(root: string): OutcomeReport {
  execFileSync(process.execPath, ['scripts/outcome-eval.ts'], { cwd: root, stdio: 'ignore' })
  return JSON.parse(
    readFileSync(join(root, '.verifiability-cache', 'outcome-eval.json'), 'utf8'),
  ) as OutcomeReport
}

function gateState(passed: boolean | undefined): DailySnapshot['gate'] {
  if (passed === undefined) {
    return 'missing'
  }
  return passed ? 'passed' : 'failed'
}

function snapshot(root: string, now: Date): DailySnapshot {
  const head = git(root, ['rev-parse', 'main'])?.trim() ?? ''
  const receipt = readReceipt(root, head)
  const ledger = summarize(
    parseLedger(readFileSync(join(root, 'docs', 'verifiability', 'defect-ledger.jsonl'), 'utf8')),
  )
  const caught = Object.values(ledger.caughtBy).reduce((total, count) => total + count, 0)
  const outcome = runOutcomeEval(root)
  return {
    at: now.toISOString(),
    head,
    gate: gateState(receipt?.passed),
    andon: readLineState(root).andon !== null,
    escapes: ledger.escapes,
    escapeRate: escapeRate(ledger, mergedCommitsSince(root, ledger.since)),
    firstPassShare: ledger.delegated === 0 ? 0 : ledger.firstPass / ledger.delegated,
    gateCatchShare: caught === 0 ? 0 : (ledger.caughtBy['gate'] ?? 0) / caught,
    recall: outcome.causing === 0 ? 0 : outcome.caughtByEither / outcome.causing,
    userShare: outcome.userShare,
    flakes24h: flakesSince(root, now.getTime() - 24 * 60 * 60 * 1000),
  }
}

if (import.meta.main) {
  const root = resolve('.')
  const path = join(receiptDir(root), 'daily.jsonl')
  const previous = readJsonLines<DailySnapshot>(path).at(-1)
  const current = snapshot(root, new Date())
  const alerts = dailyAlerts(previous, current)
  appendFileSync(path, `${JSON.stringify({ ...current, alerts })}\n`)
  process.stdout.write(`${formatDaily(current, alerts)}\n`)
  process.exitCode = alerts.length === 0 ? 0 : 1
}
