import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { resolveMergeBase } from './delegate-hygiene.ts'
import {
  describeAndon,
  git,
  pullAndon,
  readLineState,
  receiptDir,
  writeLineState,
} from './line-state.ts'

// The gate for delegated branches, and for main itself:
//
//   pnpm run gate:delegate [-- --task=<id>] [-- --allow=<rule>[@<path>] ...]
//   pnpm run gate:main                      (gates main; a failure stops the line)
//
// On main, verify and mutations run against origin/main, and hygiene judges only what landed since
// the last main commit that passed hygiene (see pickHygieneBaseline).
//
// Steps: hygiene (diff rules, batch size, the task's locked tests), the full verify profile, then
// mutation testing scoped to what changed since the merge-base. A verify failure in tests or E2E is
// re-run once; passing the second time records a flaky test instead of a defect, because an andon
// that fires on flakes stops being believed. Writes a receipt per commit into the shared git
// directory, so every worktree sees it and `scripts/merge-gated.ts` can refuse anything ungated.

export interface GateStepResult {
  readonly id: string
  readonly status: 'passed' | 'failed' | 'not-reached'
  readonly durationMs: number | null
  readonly flaky?: string | undefined
}

export interface GateReceipt {
  readonly version: 1
  readonly sha: string
  readonly baseRef: string
  readonly mergeBase: string
  readonly hygieneBase?: string | undefined
  readonly task?: string | undefined
  readonly main?: boolean | undefined
  readonly allowances: readonly string[]
  readonly steps: readonly GateStepResult[]
  readonly passed: boolean
  readonly finishedAt: string
}

interface GateStep {
  readonly id: string
  readonly args: readonly string[]
}

export interface GateOptions {
  readonly mergeBase: string
  /** Where hygiene starts judging; defaults to mergeBase. */
  readonly hygieneBase?: string | undefined
  readonly allowances: readonly string[]
  readonly task?: string | undefined
}

export function gateSteps(root: string, options: GateOptions): readonly GateStep[] {
  const script = (name: string): string => join(root, 'scripts', name)
  const { mergeBase, allowances, task } = options
  const hygieneBase = options.hygieneBase ?? mergeBase
  return [
    {
      id: 'delegate-hygiene',
      args: [
        script('delegate-hygiene.ts'),
        `--base=${hygieneBase}`,
        ...(task === undefined ? [] : [`--task=${task}`]),
        ...allowances.map((allow) => `--allow=${allow}`),
      ],
    },
    { id: 'verify', args: [script('check-registry.ts'), '--profile=verify'] },
    { id: 'browser-ltl', args: [script('browser-ltl.ts'), '--verify-digest'] },
    { id: 'mutation-changed', args: [script('mutation-check.ts'), '--changed', mergeBase] },
    {
      id: 'tier0-ast-mutation-changed',
      args: [script('ast-mutate.ts'), '--changed', `--base=${mergeBase}`],
    },
  ]
}

/** Verify steps whose failures may be flaky and earn one re-run. Everything else is a defect. */
export const RERUNNABLE_VERIFY_STEPS: ReadonlySet<string> = new Set(['unit-tests', 'e2e'])

export function receiptPath(root: string, sha: string): string {
  return join(receiptDir(root), `${sha}.json`)
}

export function readReceipt(root: string, sha: string): GateReceipt | undefined {
  try {
    return JSON.parse(readFileSync(receiptPath(root, sha), 'utf8')) as GateReceipt
  } catch {
    return undefined
  }
}

/**
 * Hygiene on main judges only what landed since main last passed hygiene, so history the
 * orchestrator already reviewed (and allowed) is not re-judged on every run until a push. Picks the
 * newest main receipt whose hygiene step passed and whose commit is an ancestor of HEAD.
 */
export function pickHygieneBaseline(
  receipts: readonly GateReceipt[],
  isAncestor: (sha: string) => boolean,
): string | undefined {
  return receipts
    .filter((receipt) => receipt.main === true)
    .filter((receipt) =>
      receipt.steps.some((step) => step.id === 'delegate-hygiene' && step.status === 'passed'),
    )
    .filter((receipt) => isAncestor(receipt.sha))
    .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))[0]?.sha
}

function readAllReceipts(root: string): GateReceipt[] {
  try {
    return readdirSync(receiptDir(root))
      .filter((name) => /^[0-9a-f]{40}\.json$/.test(name))
      .flatMap((name) => {
        const receipt = readReceipt(root, name.slice(0, -'.json'.length))
        return receipt === undefined ? [] : [receipt]
      })
  } catch {
    return []
  }
}

function resolveHygieneBase(root: string, main: boolean, mergeBase: string): string {
  if (!main) {
    return mergeBase
  }
  const isAncestor = (sha: string): boolean =>
    spawnSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd: root }).status === 0
  return pickHygieneBaseline(readAllReceipts(root), isAncestor) ?? mergeBase
}

/** The line stops when main itself fails its gate. A branch failing its own gate stops only that task. */
export function shouldPullAndon(receipt: GateReceipt): boolean {
  return receipt.main === true && !receipt.passed
}

function isClean(root: string): boolean {
  return git(root, ['status', '--porcelain', '--untracked-files=no'])?.trim() === ''
}

/** The verify step that failed in the newest timings record, from scripts/check-registry.ts. */
function lastFailedVerifyStep(root: string, since: number): string | undefined {
  const dir = join(root, '.verifiability-cache', 'timings')
  try {
    const newest = readdirSync(dir)
      .filter((name) => name.startsWith('verify-'))
      .sort()
      .at(-1)
    if (newest === undefined) {
      return undefined
    }
    const record = JSON.parse(readFileSync(join(dir, newest), 'utf8')) as {
      readonly startedAtMs: number
      readonly steps: readonly { readonly id: string; readonly status: string }[]
    }
    return record.startedAtMs >= since
      ? record.steps.find((step) => step.status === 'failed')?.id
      : undefined
  } catch {
    return undefined
  }
}

function runStep(root: string, step: GateStep): GateStepResult {
  process.stdout.write(`\n==> [delegate-gate] ${step.id}\n`)
  const startedAt = Date.now()
  const first = spawnSync(process.execPath, [...step.args], { cwd: root, stdio: 'inherit' })
  if (first.status === 0) {
    return { id: step.id, status: 'passed', durationMs: Date.now() - startedAt }
  }
  const failedStep = step.id === 'verify' ? lastFailedVerifyStep(root, startedAt) : undefined
  if (failedStep === undefined || !RERUNNABLE_VERIFY_STEPS.has(failedStep)) {
    return { id: step.id, status: 'failed', durationMs: Date.now() - startedAt }
  }
  process.stdout.write(`\n==> [delegate-gate] ${step.id} (re-run once: ${failedStep} failed)\n`)
  const second = spawnSync(process.execPath, [...step.args], { cwd: root, stdio: 'inherit' })
  return {
    id: step.id,
    status: second.status === 0 ? 'passed' : 'failed',
    durationMs: Date.now() - startedAt,
    flaky: second.status === 0 ? failedStep : undefined,
  }
}

function runSteps(root: string, steps: readonly GateStep[]): GateStepResult[] {
  const results: GateStepResult[] = steps.map((step) => ({
    id: step.id,
    status: 'not-reached',
    durationMs: null,
  }))
  for (const [index, step] of steps.entries()) {
    const result = runStep(root, step)
    results[index] = result
    if (result.status === 'failed') {
      break
    }
  }
  return results
}

interface GateArgs {
  readonly baseRef: string
  readonly allowances: readonly string[]
  readonly task: string | undefined
  readonly main: boolean
}

function parseArgs(args: readonly string[]): GateArgs {
  const flag = (name: string): string | undefined =>
    args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
  const main = args.includes('--main')
  return {
    main,
    baseRef: flag('base') ?? process.env['DELEGATE_BASE'] ?? (main ? 'origin/main' : 'main'),
    task: flag('task') ?? process.env['DELEGATE_TASK'],
    allowances: [
      ...args
        .filter((arg) => arg.startsWith('--allow='))
        .map((arg) => arg.slice('--allow='.length)),
      ...(process.env['DELEGATE_ALLOW'] ?? '').split(',').filter((value) => value.trim() !== ''),
    ],
  }
}

function report(receipt: GateReceipt, stillClean: boolean): void {
  const summary = receipt.steps.map((step) => `${step.id}=${step.status}`).join(' ')
  const verdict = receipt.passed ? 'PASSED' : 'FAILED'
  process.stdout.write(`\n[delegate-gate] ${receipt.sha.slice(0, 12)} ${verdict}: ${summary}\n`)
  for (const step of receipt.steps.filter((entry) => entry.flaky !== undefined)) {
    process.stdout.write(
      `[delegate-gate] FLAKY: ${step.flaky ?? ''} failed once and passed on re-run. Log it in the defect ledger and fix or quarantine it.\n`,
    )
  }
  if (!stillClean) {
    process.stdout.write(
      '[delegate-gate] The checkout changed during the gate; the receipt does not count.\n',
    )
  }
  if (receipt.allowances.length > 0) {
    process.stdout.write(
      `[delegate-gate] Orchestrator allowances: ${receipt.allowances.join(', ')}\n`,
    )
  }
}

function stopTheLine(root: string, receipt: GateReceipt): void {
  const failed = receipt.steps.find((step) => step.status === 'failed')?.id ?? 'checkout changed'
  const andon = {
    reason: `main failed its gate at step ${failed}`,
    commit: receipt.sha,
    pulledBy: 'gate' as const,
    pulledAt: receipt.finishedAt,
  }
  const result = pullAndon(readLineState(root), andon)
  if (result.ok) {
    writeLineState(root, result.state, { event: 'andon-pulled', ...andon })
    process.stdout.write(`[delegate-gate] ANDON: ${describeAndon(andon)}\n`)
  }
}

function recordFlakes(root: string, receipt: GateReceipt): void {
  for (const step of receipt.steps.filter((entry) => entry.flaky !== undefined)) {
    appendFileSync(
      join(receiptDir(root), 'flakes.jsonl'),
      `${JSON.stringify({ at: receipt.finishedAt, sha: receipt.sha, step: step.flaky })}\n`,
    )
  }
}

function main(): void {
  const root = resolve('.')
  const args = parseArgs(process.argv.slice(2))
  if (!isClean(root)) {
    throw new Error('The working tree has uncommitted changes. Gate a commit, not a working tree.')
  }
  const sha = git(root, ['rev-parse', 'HEAD'])?.trim() ?? ''
  const mergeBase = resolveMergeBase(root, args.baseRef)
  const hygieneBase = resolveHygieneBase(root, args.main, mergeBase)
  if (hygieneBase !== mergeBase) {
    process.stdout.write(
      `[delegate-gate] Hygiene judges changes since ${hygieneBase.slice(0, 12)}, the last main commit that passed hygiene.\n`,
    )
  }
  const steps = runSteps(
    root,
    gateSteps(root, { mergeBase, hygieneBase, allowances: args.allowances, task: args.task }),
  )
  const stillClean = isClean(root) && git(root, ['rev-parse', 'HEAD'])?.trim() === sha
  const receipt: GateReceipt = {
    version: 1,
    sha,
    baseRef: args.baseRef,
    mergeBase,
    hygieneBase,
    task: args.task,
    main: args.main,
    allowances: args.allowances,
    steps,
    passed: stillClean && steps.every((step) => step.status === 'passed'),
    finishedAt: new Date().toISOString(),
  }
  mkdirSync(receiptDir(root), { recursive: true })
  writeFileSync(receiptPath(root, sha), `${JSON.stringify(receipt, null, 2)}\n`)
  recordFlakes(root, receipt)
  report(receipt, stillClean)
  if (shouldPullAndon(receipt)) {
    stopTheLine(root, receipt)
  }
  process.exit(receipt.passed ? 0 : 1)
}

if (import.meta.main) {
  main()
}
