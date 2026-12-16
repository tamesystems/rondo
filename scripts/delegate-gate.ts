import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'

import { git, resolveMergeBase } from './delegate-hygiene.ts'

// The merge gate for delegated branches: hygiene, the full verify profile, then mutation testing
// scoped to what the branch changed (relative to its merge-base with main, not the last release
// tag). Writes a receipt for the exact commit into the shared git directory, so every worktree of
// the repository sees it and `scripts/merge-gated.ts` can refuse anything that was not gated.
//
// Usage: pnpm run gate:delegate [-- --base=main] [-- --allow=<rule>[@<path>] ...]

export interface GateStepResult {
  readonly id: string
  readonly status: 'passed' | 'failed' | 'not-reached'
  readonly durationMs: number | null
}

export interface GateReceipt {
  readonly version: 1
  readonly sha: string
  readonly baseRef: string
  readonly mergeBase: string
  readonly allowances: readonly string[]
  readonly steps: readonly GateStepResult[]
  readonly passed: boolean
  readonly finishedAt: string
}

interface GateStep {
  readonly id: string
  readonly args: readonly string[]
}

export function gateSteps(
  root: string,
  mergeBase: string,
  allowances: readonly string[],
): readonly GateStep[] {
  const script = (name: string): string => join(root, 'scripts', name)
  return [
    {
      id: 'delegate-hygiene',
      args: [
        script('delegate-hygiene.ts'),
        `--base=${mergeBase}`,
        ...allowances.map((allow) => `--allow=${allow}`),
      ],
    },
    { id: 'verify', args: [script('check-registry.ts'), '--profile=verify'] },
    { id: 'mutation-changed', args: [script('mutation-check.ts'), '--changed', mergeBase] },
    {
      id: 'tier0-ast-mutation-changed',
      args: [script('ast-mutate.ts'), '--changed', `--base=${mergeBase}`],
    },
  ]
}

export function receiptDir(root: string): string {
  const common = git(root, ['rev-parse', '--git-common-dir'])?.trim()
  if (common === undefined || common === '') {
    throw new Error('Not a git repository; no gate receipt can be written.')
  }
  return join(isAbsolute(common) ? common : resolve(root, common), 'delegate-gate')
}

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

function isClean(root: string): boolean {
  return git(root, ['status', '--porcelain', '--untracked-files=no'])?.trim() === ''
}

function runSteps(root: string, steps: readonly GateStep[]): GateStepResult[] {
  const results: GateStepResult[] = steps.map((step) => ({
    id: step.id,
    status: 'not-reached',
    durationMs: null,
  }))
  for (const [index, step] of steps.entries()) {
    process.stdout.write(`\n==> [delegate-gate] ${step.id}\n`)
    const startedAt = Date.now()
    const run = spawnSync(process.execPath, [...step.args], { cwd: root, stdio: 'inherit' })
    const passed = run.status === 0
    results[index] = {
      id: step.id,
      status: passed ? 'passed' : 'failed',
      durationMs: Date.now() - startedAt,
    }
    if (!passed) {
      break
    }
  }
  return results
}

function parseArgs(args: readonly string[]): { baseRef: string; allowances: string[] } {
  const baseRef =
    args.find((arg) => arg.startsWith('--base='))?.slice('--base='.length) ??
    process.env['DELEGATE_BASE'] ??
    'main'
  const allowances = [
    ...args.filter((arg) => arg.startsWith('--allow=')).map((arg) => arg.slice('--allow='.length)),
    ...(process.env['DELEGATE_ALLOW'] ?? '').split(',').filter((value) => value.trim() !== ''),
  ]
  return { baseRef, allowances }
}

function report(receipt: GateReceipt, stillClean: boolean): void {
  const summary = receipt.steps.map((step) => `${step.id}=${step.status}`).join(' ')
  const verdict = receipt.passed ? 'PASSED' : 'FAILED'
  process.stdout.write(`\n[delegate-gate] ${receipt.sha.slice(0, 12)} ${verdict}: ${summary}\n`)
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

function main(): void {
  const root = resolve('.')
  const { baseRef, allowances } = parseArgs(process.argv.slice(2))
  if (!isClean(root)) {
    throw new Error('The working tree has uncommitted changes. Gate a commit, not a working tree.')
  }
  const sha = git(root, ['rev-parse', 'HEAD'])?.trim() ?? ''
  const mergeBase = resolveMergeBase(root, baseRef)
  const steps = runSteps(root, gateSteps(root, mergeBase, allowances))
  const stillClean = isClean(root) && git(root, ['rev-parse', 'HEAD'])?.trim() === sha
  const receipt: GateReceipt = {
    version: 1,
    sha,
    baseRef,
    mergeBase,
    allowances,
    steps,
    passed: stillClean && steps.every((step) => step.status === 'passed'),
    finishedAt: new Date().toISOString(),
  }
  mkdirSync(receiptDir(root), { recursive: true })
  writeFileSync(receiptPath(root, sha), `${JSON.stringify(receipt, null, 2)}\n`)
  report(receipt, stillClean)
  process.exit(receipt.passed ? 0 : 1)
}

if (import.meta.main) {
  main()
}
