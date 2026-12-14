import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { gitAt } from '../packages/rondo-packager/src/index.ts'
import type { RatchetBaselineFile } from './ast-mutate.ts'
import { checkTier0Purity } from './tier0-purity.ts'
import type { Z3ProofsManifest } from './z3-verify.ts'

// SQLite-TH3-inspired Continuous Verifiability Qualification Driver (`pnpm run qualify`).
// Separates the fast Public PR Ratchet (`verify` + changed Tier-0 AST mutants) from exhaustive
// Release Qualification (`--full` runs full Tier-0 AST mutation + multi-seed DST + Chrome LTL).
// Zero binary state committed to git — all ledgers under `docs/verifiability/` are sorted JSON.

const ROOT = resolve('.')
const BASELINE_PATH = resolve(ROOT, 'docs/verifiability/ratchet-baseline.json')
const Z3_PROOFS_PATH = resolve(ROOT, 'docs/verifiability/z3-proofs.json')

interface StepResult {
  readonly name: string
  readonly ok: boolean
  readonly durationMs: number
  readonly detail: string
}

function runCommandStep(name: string, command: string, args: readonly string[]): StepResult {
  const start = Date.now()
  const nodeOpts = [process.env.NODE_OPTIONS ?? '', '--no-experimental-webstorage'].join(' ').trim()
  const run = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', NODE_OPTIONS: nodeOpts },
    maxBuffer: 32 * 1024 * 1024,
  })
  const durationMs = Date.now() - start
  const ok = run.status === 0
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`.trim()
  const tailLine = output.split('\n').filter(Boolean).at(-1) ?? (ok ? 'ok' : `exit ${run.status}`)
  if (!ok) {
    process.stderr.write(`\n[FAIL] ${name}:\n${output}\n`)
  }
  return { name, ok, durationMs, detail: tailLine }
}

function runPurityStep(): StepResult {
  const start = Date.now()
  const violations = checkTier0Purity(ROOT)
  const durationMs = Date.now() - start
  if (violations.length > 0) {
    process.stderr.write(`\n[FAIL] Tier-0 AST Purity Gate:\n${violations.join('\n')}\n`)
  }
  return {
    name: 'tier0-ast-purity',
    ok: violations.length === 0,
    durationMs,
    detail: violations.length === 0 ? '0 purity violations' : `${violations.length} violation(s)`,
  }
}

function summarizeLedgers(): {
  readonly tier0Kernels: number
  readonly tier0TotalSites: number
  readonly tier0Killed: number
  readonly tier0Crashed: number
  readonly tier0Resolved: number
  readonly tier0Survived: number
  readonly z3Theorems: number
  readonly z3ObservedRows: number
  readonly z3Witnesses: number
  readonly z3EquivalenceProofs: number
} {
  const baseline = existsSync(BASELINE_PATH)
    ? (JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as RatchetBaselineFile)
    : undefined
  const z3 = existsSync(Z3_PROOFS_PATH)
    ? (JSON.parse(readFileSync(Z3_PROOFS_PATH, 'utf8')) as Z3ProofsManifest)
    : undefined
  const kernels = baseline?.kernels ?? []
  const theorems = z3?.theorems ?? []
  const tier0TotalSites = kernels.reduce((sum, k) => sum + k.total, 0)
  const tier0Killed = kernels.reduce((sum, k) => sum + k.killed, 0)
  const tier0Crashed = kernels.reduce((sum, k) => sum + (k.crashed ?? 0), 0)
  const tier0Resolved = kernels.reduce(
    (sum, k) => sum + k.killed + (k.crashed ?? 0) + k.equivalentWithProof + k.compileError,
    0,
  )
  const tier0Survived = kernels.reduce((sum, k) => sum + k.survived, 0)
  return {
    tier0Kernels: kernels.length,
    tier0TotalSites,
    tier0Killed,
    tier0Crashed,
    tier0Resolved,
    tier0Survived,
    z3Theorems: theorems.length,
    z3ObservedRows: theorems.reduce((sum, t) => sum + t.observedRows, 0),
    z3Witnesses: theorems.reduce((sum, t) => sum + t.synthesizedWitnesses, 0),
    z3EquivalenceProofs: z3?.equivalenceProofs.length ?? 0,
  }
}

function main(): void {
  const full = process.argv.includes('--full')
  const git = gitAt(ROOT)
  const sha = git(['rev-parse', '--short', 'HEAD']) ?? 'unknown'
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'unknown'

  const steps: StepResult[] = [
    runPurityStep(),
    runCommandStep('z3-smt-proofs', process.execPath, ['scripts/z3-verify.ts']),
    runCommandStep('statechart-protocols', process.execPath, ['scripts/check-statecharts.ts']),
    runCommandStep(
      full ? 'tier0-ast-mutation-cold' : 'tier0-ast-mutation-changed',
      process.execPath,
      full ? ['scripts/ast-mutate.ts', '--no-cache'] : ['scripts/ast-mutate.ts', '--changed'],
    ),
    runCommandStep('deterministic-simulation', 'pnpm', ['run', 'sim']),
  ]

  if (full) {
    steps.push(runCommandStep('browser-ltl-fuzzer', 'pnpm', ['run', 'fuzz:browser']))
  }

  const ledgers = summarizeLedgers()
  const allOk = steps.every((s) => s.ok)
  const resolvedPct =
    ledgers.tier0TotalSites === 0
      ? 100
      : Number(((ledgers.tier0Resolved / ledgers.tier0TotalSites) * 100).toFixed(2))

  process.stdout.write(
    `\n=== Rondo Verifiability Qualification (${full ? 'TH3 FULL' : 'PR RATCHET'}) @ ${branch} (${sha}) ===\n`,
  )
  for (const step of steps) {
    const tag = step.ok ? 'PASS' : 'FAIL'
    process.stdout.write(`  [${tag}] ${step.name} (${step.durationMs}ms) — ${step.detail}\n`)
  }
  process.stdout.write(
    `  Ledger: ${ledgers.tier0Kernels} Tier-0 kernels (${ledgers.tier0Resolved}/${ledgers.tier0TotalSites} resolved = ${resolvedPct}%; ${ledgers.tier0Killed} killed, ${ledgers.tier0Crashed} crashed, ${ledgers.tier0Survived} ceiling), ${ledgers.z3Theorems} implementation-bound Z3 theorems (${ledgers.z3ObservedRows} prod rows, ${ledgers.z3Witnesses} extracted witnesses), ${ledgers.z3EquivalenceProofs} Z3 equivalence proofs.\n`,
  )

  if (!allOk) {
    process.exitCode = 1
  }
}

if (import.meta.main) {
  main()
}
