import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'

import { gitAt } from '../packages/rondo-packager/src/index.ts'
import { computeRatePct, runAstMutation, type AstMutateRunReport } from './ast-mutate.ts'
import {
  BUILD_RECEIPT_ENV_VAR,
  buildCheckCatalog,
  buildStudioWithDigest,
  createInvocationReceiptPath,
  type CheckStep,
} from './check-registry.ts'
import { checkTier0Purity, createValueDependencyGraph } from './tier0-purity.ts'

// SQLite-TH3-inspired Continuous Verifiability Qualification Driver (`pnpm run qualify`).
// Separates the fast Public PR Ratchet (`verify` + changed Tier-0 AST mutants) from exhaustive
// Release Qualification (`--full` runs cold Tier-0 AST mutation + multi-seed DST + single Studio
// build with immutable `dist/` digest verification + Chrome LTL).
// Reports live structured runner verdicts directly (never re-reading committed baseline JSON).

const ROOT = resolve('.')

interface StepResult {
  readonly name: string
  readonly ok: boolean
  readonly durationMs: number
  readonly detail: string
}

function runRegistryStep(
  step: CheckStep,
  extraEnv?: Readonly<Record<string, string | undefined>>,
): StepResult {
  const start = Date.now()
  const nodeOpts = [process.env.NODE_OPTIONS ?? '', '--no-experimental-webstorage'].join(' ').trim()
  const run = spawnSync(process.execPath, [...step.args], {
    cwd: step.cwd ?? ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv, NO_COLOR: '1', NODE_OPTIONS: nodeOpts },
    maxBuffer: 32 * 1024 * 1024,
  })
  const durationMs = Date.now() - start
  const ok = run.status === 0
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`.trim()
  const tailLine = output.split('\n').filter(Boolean).at(-1) ?? (ok ? 'ok' : `exit ${run.status}`)
  if (!ok) {
    process.stderr.write(`\n[FAIL] ${step.id}:\n${output}\n`)
  }
  return { name: step.id, ok, durationMs, detail: tailLine }
}

function runPurityStep(): StepResult {
  const start = Date.now()
  const graph = createValueDependencyGraph(ROOT)
  const violations = checkTier0Purity(ROOT, graph)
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

/** Formats live structured verdicts directly from `runAstMutation` (never from static JSON). */
export function formatLiveMutationVerdictSummary(report: AstMutateRunReport): string {
  const scopeTag = report.coldSweep
    ? `cold sweep${report.coldSweepReason !== undefined ? ` (${report.coldSweepReason})` : ''}`
    : report.mode
  if (report.summaries.length === 0) {
    return `${report.selectedKernels.length}/${report.totalManifestKernels} Tier-0 kernels selected (${scopeTag}; 0 executed, 0 cached)`
  }
  const total = report.summaries.reduce((sum, k) => sum + k.total, 0)
  const killed = report.summaries.reduce((sum, k) => sum + k.killed, 0)
  const crashed = report.summaries.reduce((sum, k) => sum + k.crashed, 0)
  const compileError = report.summaries.reduce((sum, k) => sum + k.compileError, 0)
  const survived = report.summaries.reduce((sum, k) => sum + k.survived, 0)
  const timeout = report.summaries.reduce((sum, k) => sum + k.timeout, 0)
  const inconclusive = report.summaries.reduce((sum, k) => sum + k.inconclusive, 0)
  const killedPct = computeRatePct(killed, total)
  const caughtPct = computeRatePct(killed + crashed, total)
  return `${report.summaries.length}/${report.totalManifestKernels} Tier-0 kernels (${scopeTag}; ${report.executedCount} executed, ${report.cachedCount} cached): ${killed}/${total} killed (${killedPct}% behavioral), ${crashed} crashed (${caughtPct}% caught), ${compileError} compile-err, ${survived} survived, ${timeout} timeout, ${inconclusive} inconclusive`
}

async function runMutationStep(full: boolean): Promise<{
  readonly step: StepResult
  readonly report: AstMutateRunReport
}> {
  const start = Date.now()
  const report = await runAstMutation({
    rootDir: ROOT,
    changed: !full,
    noCache: full,
    silent: false,
  })
  const durationMs = Date.now() - start
  if (!report.ok) {
    process.stderr.write(
      `\n[FAIL] Tier-0 AST Mutation Ratchet:\n${report.regressions.join('\n')}\n`,
    )
  }
  return {
    step: {
      name: full ? 'tier0-ast-mutation-cold' : 'tier0-ast-mutation-changed',
      ok: report.ok,
      durationMs,
      detail: formatLiveMutationVerdictSummary(report),
    },
    report,
  }
}

function runBuildStudioStep(receiptPath: string): StepResult {
  const start = Date.now()
  try {
    const manifest = buildStudioWithDigest(ROOT, receiptPath)
    return {
      name: 'build-studio',
      ok: true,
      durationMs: Date.now() - start,
      detail: `${manifest.fileCount} files (sha256:${manifest.digest.slice(0, 12)}, src:${manifest.sourceFingerprint.slice(0, 12)})`,
    }
  } catch (caught: unknown) {
    const detail = caught instanceof Error ? caught.message : String(caught)
    process.stderr.write(`\n[FAIL] build-studio:\n${detail}\n`)
    return {
      name: 'build-studio',
      ok: false,
      durationMs: Date.now() - start,
      detail,
    }
  }
}

function requireStep(catalog: Readonly<Record<string, CheckStep>>, id: string): CheckStep {
  const step = catalog[id]
  if (step === undefined) {
    throw new Error(`Missing required check-registry step "${id}"`)
  }
  return step
}

async function main(): Promise<void> {
  const full = process.argv.includes('--full')
  const git = gitAt(ROOT)
  const sha = git(['rev-parse', '--short', 'HEAD']) ?? 'unknown'
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'unknown'
  const catalog = buildCheckCatalog(ROOT)

  const steps: StepResult[] = [
    runPurityStep(),
    runRegistryStep(requireStep(catalog, 'statecharts')),
  ]
  const mutation = await runMutationStep(full)
  steps.push(mutation.step)
  steps.push(runRegistryStep(requireStep(catalog, 'sim')))

  if (full) {
    const receiptPath = createInvocationReceiptPath(ROOT, 'studio')
    const receiptEnv = { [BUILD_RECEIPT_ENV_VAR]: receiptPath }
    try {
      const buildStep = runBuildStudioStep(receiptPath)
      steps.push(buildStep)
      if (buildStep.ok) {
        steps.push(runRegistryStep(requireStep(catalog, 'build-player')))
        steps.push(runRegistryStep(requireStep(catalog, 'smoke-stacks'), receiptEnv))
        steps.push(runRegistryStep(requireStep(catalog, 'browser-ltl'), receiptEnv))
      }
    } finally {
      rmSync(receiptPath, { force: true })
    }
  }

  const allOk = steps.every((s) => s.ok)

  process.stdout.write(
    `\n=== Rondo Verifiability Qualification (${full ? 'TH3 FULL' : 'PR RATCHET'}) @ ${branch} (${sha}) ===\n`,
  )
  for (const step of steps) {
    const tag = step.ok ? 'PASS' : 'FAIL'
    process.stdout.write(`  [${tag}] ${step.name} (${step.durationMs}ms) — ${step.detail}\n`)
  }
  process.stdout.write(
    `  Live Tier-0 Verdicts: ${formatLiveMutationVerdictSummary(mutation.report)}\n`,
  )

  if (!allOk) {
    process.exitCode = 1
  }
}

if (import.meta.main) {
  main().catch((caught: unknown) => {
    const detail = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught)
    process.stderr.write(`${detail}\n`)
    process.exit(1)
  })
}
